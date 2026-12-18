import { randomUUID } from "node:crypto";
import { getPayload } from "payload";

import { MCPX_CONNECTIONS_SLUG } from "../../../src/index.js";
import { buildFixtureConfig } from "../../fixtures/config.js";

import type { McpxPluginOptions } from "../../../src/index.js";
import type {
	CollectionConfig,
	Config,
	DatabaseAdapterObj,
	GlobalConfig,
	KVAdapterResult,
	Payload,
	SanitizedConfig,
} from "payload";

const DEFAULT_CACHE_KEY = "mcpx-integration";

/**
 * The origin of the requests the specs send. `oauth` needs it as `serverURL`,
 * which also makes Payload refuse a session cookie without a same-origin
 * `Origin` header.
 */
export const SERVER_URL = "http://localhost";

export const USER = { email: "mcpx@example.com", password: "mcpx-secret" };

export interface Booted {
	config: Promise<SanitizedConfig>;
	payload: Payload;
	/**
	 * Shared by `getPayload` and `handleEndpoints`, so both reach this instance.
	 */
	cacheKey: string;
}

/**
 * `getPayload` caches by `key`, so a spec that boots a different plugin config
 * must pass its own or it silently reuses the default instance.
 */
export const bootPayload = async (
	args: {
		key?: string;
		plugin?: Partial<McpxPluginOptions>;
		users?: CollectionConfig;
		collections?: CollectionConfig[];
		globals?: GlobalConfig[];
		db?: DatabaseAdapterObj;
		kv?: KVAdapterResult;
		admin?: Config["admin"];
		serverURL?: string;
		previousSecrets?: string[];
		sharp?: unknown;
		disableOnInit?: boolean;
	} = {},
): Promise<Booted> => {
	const cacheKey = args.key ?? DEFAULT_CACHE_KEY;
	const config = buildFixtureConfig({
		...(args.plugin === undefined ? {} : { plugin: args.plugin }),
		...(args.users === undefined ? {} : { users: args.users }),
		...(args.collections === undefined
			? {}
			: { collections: args.collections }),
		...(args.globals === undefined ? {} : { globals: args.globals }),
		...(args.db === undefined ? {} : { db: args.db }),
		...(args.kv === undefined ? {} : { kv: args.kv }),
		...(args.admin === undefined ? {} : { admin: args.admin }),
		...(args.serverURL === undefined ? {} : { serverURL: args.serverURL }),
		...(args.previousSecrets === undefined
			? {}
			: { previousSecrets: args.previousSecrets }),
		...(args.sharp === undefined ? {} : { sharp: args.sharp }),
	});
	const payload = await getPayload({
		config,
		key: cacheKey,
		...(args.disableOnInit === undefined
			? {}
			: { disableOnInit: args.disableOnInit }),
	});

	return { config, payload, cacheKey };
};

let seeded = 0;

/**
 * Creates a user with a Payload API key, whose save creates the key's
 * connection, and sets that connection to `scopes` (default `publish delete reports`).
 * `user` is merged over the generated email and password. `key` is the full
 * `Authorization` header value.
 */
export const seedConnection = async (
	payload: Payload,
	args: { scopes?: string; user?: Record<string, unknown> } = {},
): Promise<{
	userId: number | string;
	connectionId: number | string;
	key: string;
}> => {
	const apiKey = randomUUID();
	seeded += 1;
	const user = await payload.create({
		collection: "users",
		data: {
			email: `mcpx-${String(seeded)}@example.com`,
			password: USER.password,
			...args.user,
			enableAPIKey: true,
			apiKey,
		},
		disableVerificationEmail: true,
		overrideAccess: true,
	});
	const { docs } = await payload.update({
		collection: MCPX_CONNECTIONS_SLUG as never,
		where: { slot: { equals: `apiKey:${String(user.id)}` } },
		data: { scopes: args.scopes ?? "publish delete reports" },
		overrideAccess: true,
	});

	return {
		userId: user.id,
		connectionId: docs[0]!.id,
		key: `users API-Key ${apiKey}`,
	};
};

/**
 * Moves the connection `id` to trash, as its owner deleting it in the admin
 * would.
 */
export const trashConnection = async (
	payload: Payload,
	id: number | string,
): Promise<void> => {
	await payload.update({
		collection: MCPX_CONNECTIONS_SLUG as never,
		id,
		data: { deletedAt: new Date().toISOString() },
		overrideAccess: true,
	});
};

/**
 * Creates an English draft through the Local API, bypassing the endpoint.
 */
export const createDraft = <Doc>(
	payload: Payload,
	collection: "pages" | "posts",
	data: Record<string, unknown>,
): Promise<Doc> =>
	payload.create({
		collection,
		locale: "en",
		draft: true,
		data,
		overrideAccess: true,
	}) as Promise<Doc>;

/**
 * The latest draft in one locale, without falling back to another.
 */
export const readDraft = <Doc>(
	payload: Payload,
	collection: "pages" | "posts",
	id: number | string,
	locale = "en",
): Promise<Doc> =>
	payload.findByID({
		collection,
		id,
		depth: 0,
		draft: true,
		locale,
		fallbackLocale: false,
		overrideAccess: true,
	}) as Promise<Doc>;

/**
 * Every document and version of the named collections and globals, in all
 * locales and past access control. A refusal leaves it unchanged.
 */
export const storedState = async (
	payload: Payload,
	slugs: { collections?: string[]; globals?: string[] },
): Promise<Record<string, unknown>> => {
	const read = { locale: "all", depth: 0, overrideAccess: true } as const;

	const collections = (slugs.collections ?? []).map(async (slug) => {
		const collection = slug as never;
		const { docs } = await payload.find({
			...read,
			collection,
			draft: true,
			pagination: false,
			overrideAccess: true,
		});
		const versions = payload.collections[collection]?.config.versions
			? (
					await payload.findVersions({
						...read,
						collection,
						pagination: false,
						overrideAccess: true,
					})
				).docs
			: undefined;

		return [slug, { docs, versions }] as const;
	});

	const globals = (slugs.globals ?? []).map(async (slug) => {
		const global = slug as never;
		const doc = await payload.findGlobal({
			...read,
			slug: global,
			draft: true,
			overrideAccess: true,
		});
		const versions = payload.globals.config.find((entry) => entry.slug === slug)
			?.versions
			? (
					await payload.findGlobalVersions({
						...read,
						slug: global,
						pagination: false,
						overrideAccess: true,
					})
				).docs
			: undefined;

		return [slug, { doc, versions }] as const;
	});

	return Object.fromEntries(await Promise.all([...collections, ...globals]));
};

/**
 * A one-pixel PNG, so a real file lands on disk without needing sharp.
 */
export const PIXEL = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
);

export const createMedia = (
	payload: Payload,
	alt: string,
): Promise<{ id: number | string }> =>
	payload.create({
		collection: "media" as never,
		data: { alt },
		file: {
			data: PIXEL,
			mimetype: "image/png",
			name: "pixel.png",
			size: PIXEL.length,
		},
		overrideAccess: true,
	});
