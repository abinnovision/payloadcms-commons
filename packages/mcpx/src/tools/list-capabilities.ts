import { hasDraftValidationEnabled } from "payload/shared";

import { globalConfig } from "./document.js";
import { reachableActions, slugsFor } from "./shared.js";
import { defineBuiltinTool, isToolVisible } from "../define-tool.js";
import { translateStatic, translatorFor } from "../i18n.js";
import { jsonResult } from "../result.js";
import { MCPX_ISSUES_URL, MCPX_REPOSITORY_URL } from "../version.js";

import type { McpxAction } from "../action.js";
import type { McpxBuiltinEnv } from "../types.js";
import type { LabelFunction, StaticLabel } from "payload";

const DESCRIPTION = `Lists what this connection may do. Call it first. Returns each collection and global the connection can read or write, with whether it can create, publish, has drafts and exposes versions to findVersions, and a collection's "idType". Also returns the locales, the "limits" on page size and depth, and the enabled custom tools.`;

const ACTIONS = ` An entry's "actions" lists what runAction can run on it.`;

const DIAGNOSTICS = ` Its "server" block holds the server version with repository and issue links, for a bug report.`;

const translateLabel = (
	env: McpxBuiltinEnv,
	label: LabelFunction | StaticLabel | undefined,
	fallback: string,
): string => {
	const { i18n, t } = env.req;
	const resolved = typeof label === "function" ? label({ i18n, t }) : label;

	return translateStatic(resolved, i18n) ?? fallback;
};

// Omitted where the entity has no action this request may run.
const actionsField = (
	actions: McpxAction[],
	kind: McpxAction["kind"],
	slug: string,
) => {
	const own = actions.filter(
		(action) => action.kind === kind && action.slug === slug,
	);

	return own.length === 0
		? {}
		: {
				actions: own.map((action) => ({
					name: action.name,
					scope: action.scope,
					method: action.method,
					requires: action.requires,
					description: action.description,
				})),
			};
};

/**
 * Registered for every connection, even one that reaches nothing, so a client
 * always has a tool to call and gets an empty surface described instead of an
 * empty tool list. The response comes from the request env and the sanitized
 * config, not the content model, so it stays the same size as a deployment
 * grows.
 */
export const listCapabilities = defineBuiltinTool({
	name: "listCapabilities",
	description: (env) =>
		`${DESCRIPTION}${reachableActions(env).length > 0 ? ACTIONS : ""}${env.diagnostics ? DIAGNOSTICS : ""}`,
	annotations: { readOnlyHint: true, openWorldHint: false },
	available: () => true,
	inputSchema: () => ({}),
	handler: async ({ env }) => {
		const { payload } = env.req;
		const translate = translatorFor(env.req.i18n);
		const creatable = slugsFor(env, "create").collections;
		const actions = reachableActions(env);

		const collections = env.exposure.collections.flatMap((entry) => {
			const collection = payload.collections[entry.slug];

			if (!collection || !env.collections.readable.includes(entry.slug)) {
				return [];
			}

			const { config } = collection;
			const description = translate(config.admin.description);

			return [
				{
					slug: entry.slug,
					labels: {
						singular: translateLabel(env, config.labels.singular, entry.slug),
						plural: translateLabel(env, config.labels.plural, entry.slug),
					},
					...(description === undefined ? {} : { description }),
					read: true,
					write: env.collections.writable.includes(entry.slug),
					/*
					 * Stated separately because it is the one narrowing of `write`
					 * a client cannot infer: `createDocument` drops an upload
					 * collection whose files MCP does not accept from its enum, and
					 * where it is the only writable one the tool is not registered
					 * at all, leaving nothing else to read it off.
					 */
					create: creatable.includes(entry.slug),
					publish: env.collections.publishable.includes(entry.slug),
					drafts: entry.hasDrafts,
					versions: entry.hasVersions,
					draftValidation: hasDraftValidationEnabled(config),
					idType: collection.customIDType ?? payload.db.defaultIDType,
					...actionsField(actions, "collection", entry.slug),
				},
			];
		});

		const globals = env.exposure.globals.flatMap((entry) => {
			const config = globalConfig(payload, entry.slug);

			if (!config || !env.globals.readable.includes(entry.slug)) {
				return [];
			}

			const description = translate(config.admin.description);

			return [
				{
					slug: entry.slug,
					// A global carries one label, not a singular/plural pair.
					label: translateLabel(env, config.label, entry.slug),
					...(description === undefined ? {} : { description }),
					read: true,
					write: env.globals.writable.includes(entry.slug),
					publish: env.globals.publishable.includes(entry.slug),
					drafts: entry.hasDrafts,
					versions: entry.hasVersions,
					draftValidation: hasDraftValidationEnabled(config),
					// No idType: a global is a singleton with no id.
					...actionsField(actions, "global", entry.slug),
				},
			];
		});

		const tools: string[] = [];

		for (const tool of env.exposure.tools) {
			// eslint-disable-next-line no-await-in-loop
			if (await isToolVisible(tool, env)) {
				tools.push(tool.name);
			}
		}

		return jsonResult({
			collections,
			...(globals.length > 0 ? { globals } : {}),
			locales: env.localization
				? {
						codes: env.localization.locales,
						default: env.localization.defaultLocale,
					}
				: null,
			limits: env.limits,
			tools,
			...(env.diagnostics
				? {
						server: {
							name: env.diagnostics.name,
							version: env.diagnostics.version,
							repository: MCPX_REPOSITORY_URL,
							issues: MCPX_ISSUES_URL,
						},
					}
				: {}),
		});
	},
});
