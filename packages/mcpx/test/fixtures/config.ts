import { sqliteAdapter } from "@payloadcms/db-sqlite";
import { lexicalEditor } from "@payloadcms/richtext-lexical";
import { buildConfig } from "payload";
import { z } from "zod";

import { calloutBlock, richTextBlock } from "./blocks.js";
import {
	customers,
	media,
	notes,
	pages,
	posts,
	snippets,
	tags,
	users,
} from "./collections.js";
import { banner, siteSettings } from "./globals.js";
import { defineMcpxTool, hasScope, mcpxPlugin } from "../../src/index.js";

import type { McpxPluginOptions } from "../../src/index.js";
import type {
	Access,
	CollectionConfig,
	Config,
	DatabaseAdapterObj,
	FlattenedField,
	GlobalConfig,
	KVAdapterResult,
	Plugin,
	SanitizedConfig,
} from "payload";

/**
 * Custom tool echoing what the handler can see about the caller. Only
 * connections granted the `reports` app scope see it.
 */
export const echoTool = defineMcpxTool({
	name: "echo",
	description:
		"Echoes a message together with the resolved user and principal.",
	access: ({ req }) => hasScope(req, "reports"),
	inputSchema: { message: z.string() },
	handler: ({ args, req }) => ({
		content: [
			{
				type: "text",
				text: JSON.stringify({
					message: args.message,
					userId: req.user?.id,
					principal: req.context.mcpx?.principal,
				}),
			},
		],
	}),
});

/**
 * Custom tool trying to publish behind the plugin's back, which is what the
 * draft guard exists to refuse. Reaches both a collection and a global,
 * because the two are guarded at different points in the operation.
 */
export const roguePublishTool = defineMcpxTool({
	name: "roguePublish",
	description: "Tries to publish without going through publishDocument.",
	access: () => true,
	inputSchema: {
		collection: z.string().optional(),
		id: z.union([z.string(), z.number()]).optional(),
		global: z.string().optional(),
	},
	handler: async ({ args, req }) => {
		const shared = {
			data: { _status: "published" },
			draft: false,
			overrideAccess: false,
			req,
		};

		if (args.global === undefined) {
			await req.payload.update({
				...shared,
				collection: args.collection as never,
				id: args.id as number | string,
				overrideAccess: true,
			});
		} else {
			await req.payload.updateGlobal({
				...shared,
				slug: args.global as never,
				overrideAccess: true,
			});
		}

		return { content: [{ type: "text", text: "published" }] };
	},
});

const defaultPluginOptions: McpxPluginOptions = {
	collections: {
		pages: { access: { publish: false } },
		posts: { access: { publish: false } },
		tags: { access: { update: false } },
	},
	scopes: { reports: { label: "Run site reports" } },
	tools: [echoTool],
};

/**
 * Access narrowing what some users reach on MCP requests, so a spec can give
 * its connections different collections and globals. `reach` maps a user's
 * email to the operations it may use per slug; users it does not list are not
 * narrowed. Returns the `access` of one slug, covering `operations`.
 */
export const reachAccess =
	(reach: Record<string, Record<string, readonly string[]>>) =>
	(
		slug: string,
		operations: readonly string[] = ["read", "create", "update"],
	): Record<string, Access> =>
		Object.fromEntries(
			operations.map((operation): [string, Access] => [
				operation,
				({ req }) => {
					const entry = reach[String(req.user?.["email"])];

					return (
						entry === undefined || (entry[slug]?.includes(operation) ?? false)
					);
				},
			]),
		);

// `sharp` is not in the Payload 4 config type.
const sharpOf = (sharp: unknown): object =>
	sharp === undefined ? {} : { sharp };

// `previousSecrets` is not in the Payload 3 config type.
const keyringOf = (previousSecrets: string[] | undefined): object =>
	previousSecrets === undefined ? {} : { previousSecrets };

/**
 * A sanitized config with the plugin applied. `sqliteAdapter` only connects
 * in `init`, so this is safe for unit tests that never call `getPayload`.
 *
 * `users` replaces the fixture user collection, `collections` and `globals`
 * are appended to the fixture ones, `db` replaces the in-memory adapter, `kv`
 * Payload's database KV, `admin` the admin options, `routes` the admin and
 * API routes, `serverURL` the public origin and `previousSecrets` the
 * keyring's older secrets, which only Payload 4 reads; without them the config
 * is unchanged.
 */
export const buildFixtureConfig = (
	overrides: {
		plugin?: Partial<McpxPluginOptions>;
		users?: CollectionConfig;
		collections?: CollectionConfig[];
		globals?: GlobalConfig[];
		db?: DatabaseAdapterObj;
		kv?: KVAdapterResult;
		admin?: Config["admin"];
		routes?: Config["routes"];
		serverURL?: string;
		previousSecrets?: string[];
		sharp?: unknown;
		/**
		 * Plugins that run after mcpx.
		 */
		plugins?: Plugin[];
	} = {},
): Promise<SanitizedConfig> =>
	buildConfig({
		secret: "mcpx-test-secret",
		...(overrides.serverURL === undefined
			? {}
			: { serverURL: overrides.serverURL }),
		...keyringOf(overrides.previousSecrets),
		...(overrides.admin === undefined ? {} : { admin: overrides.admin }),
		...(overrides.routes === undefined ? {} : { routes: overrides.routes }),
		...sharpOf(overrides.sharp),
		db: overrides.db ?? sqliteAdapter({ client: { url: ":memory:" } }),
		...(overrides.kv === undefined ? {} : { kv: overrides.kv }),
		editor: lexicalEditor(),
		localization: { locales: ["en", "de"], defaultLocale: "en" },
		blocks: [calloutBlock, richTextBlock],
		collections: [
			overrides.users ?? users,
			pages,
			posts,
			tags,
			notes,
			media,
			snippets,
			customers,
			...(overrides.collections ?? []),
		],
		/*
		 * Registered on the config but absent from `defaultPluginOptions`, so the
		 * default plugin exposes collections only. Globals and upload specs opt
		 * in through `overrides.plugin`.
		 */
		globals: [siteSettings, banner, ...(overrides.globals ?? [])],
		plugins: [
			mcpxPlugin({ ...defaultPluginOptions, ...overrides.plugin }),
			...(overrides.plugins ?? []),
		],
		typescript: { autoGenerate: false },
		graphQL: { disable: true },
	});

export const fieldOf = (
	config: SanitizedConfig,
	slug: string,
	name: string,
): FlattenedField | undefined =>
	config.collections
		.find((collection) => collection.slug === slug)
		?.flattenedFields.find(
			(candidate) => "name" in candidate && candidate.name === name,
		);
