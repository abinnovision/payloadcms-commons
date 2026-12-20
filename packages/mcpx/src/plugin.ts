import { definePlugin, InvalidConfiguration } from "payload";

import { ensureAccessWrapped } from "./access.js";
import { collectActions } from "./actions/collect.js";
import { createProposeChangesTool } from "./changes/tool.js";
import { createConnectionsCollection } from "./connections/collection.js";
import { withConnections } from "./connections/user-collection.js";
import { createMcpxHandler, methodNotAllowed } from "./endpoint/handler.js";
import {
	createDownloadHandler,
	createUploadHandler,
} from "./endpoint/upload.js";
import { leaseKvSlug } from "./leases/lease.js";
import { createConsentLoader, createMcpxAuthlet } from "./oauth/authlet.js";
import { decideEndpoint } from "./oauth/decide.js";
import { oauthEndpoints } from "./oauth/endpoints.js";
import { normalizeOptions, reconcileOptions } from "./options.js";
import { knownScopes } from "./scopes.js";
import { SETTINGS } from "./settings.js";
import { BUILTIN_TOOLS } from "./tools/builtin.js";
import {
	installDraftGuards,
	installGlobalDraftGuards,
} from "./write/draft-guard.js";

import type { PayloadHolder } from "./connections/tokens.js";
import type { McpxAuthlet } from "./oauth/authlet.js";
import type { NormalizedOptions } from "./options.js";
import type { McpxSettings } from "./settings.js";
import type { McpxExposedEntity, McpxPluginOptions } from "./types.js";
import type {
	CollectionSlug,
	Config,
	GlobalSlug,
	Payload,
	SanitizedConfig,
} from "payload";

/*
 * Filled in `onInit`: the sanitized config is a different object than the one
 * the plugin sees. Kept in the global symbol registry, so every loaded copy of
 * mcpx shares one map.
 */
const initialized = ((globalThis as unknown as Record<symbol, unknown>)[
	Symbol.for("@abinnovision/payloadcms-mcpx/initialized")
] ??= new WeakMap()) as WeakMap<SanitizedConfig, NormalizedOptions>;

/**
 * The normalized options of the plugin installed on `payload`. Throws where
 * the plugin is not installed or Payload has not run `onInit`.
 */
export const optionsOf = (payload: Payload): NormalizedOptions => {
	const options = initialized.get(payload.config);

	if (options === undefined) {
		throw new Error(
			"[payloadcms-mcpx] The plugin is not installed on this Payload instance, or Payload has not been initialized.",
		);
	}

	return options;
};

/*
 * Built at config build, so a URL or secret authlet refuses fails there. Where
 * OAuth is on only by default, a refusal turns it off with a reason instead.
 */
const buildAuthlet = (
	config: Config,
	normalized: NormalizedOptions,
	instance: PayloadHolder,
	explicit: boolean,
): McpxAuthlet | undefined => {
	if (!normalized.oauth) {
		return undefined;
	}

	try {
		return createMcpxAuthlet(config, normalized, instance);
	} catch (error) {
		if (explicit) {
			throw error;
		}

		normalized.oauth = undefined;
		normalized.oauthOff =
			error instanceof Error ? error.message : String(error);

		return undefined;
	}
};

/**
 * What the plugin installed on `payload` exposes, for plugins that build on
 * it. Throws where the plugin is not installed or Payload has not run
 * `onInit`.
 */
export const mcpxExposureOf = (
	payload: Payload,
): {
	collections: { slug: CollectionSlug; drafts: boolean }[];
	globals: { slug: GlobalSlug; drafts: boolean }[];
	tools: string[];
	scopes: string[];
} => {
	const options = optionsOf(payload);
	const entities = (exposed: McpxExposedEntity[]) =>
		exposed.map(({ slug, hasDrafts }) => ({ slug, drafts: hasDrafts }));

	return {
		collections: entities(options.collections),
		globals: entities(options.globals),
		tools: options.tools.map((tool) => tool.name),
		scopes: knownScopes(options),
	};
};

// Payload 4 passes `{ options }`, Payload 3 spreads the options into the arguments.
const pluginOptions = (args: object): McpxPluginOptions => {
	if ("options" in args) {
		return args.options as McpxPluginOptions;
	}

	const {
		config: _config,
		plugins: _plugins,
		...rest
	} = args as Record<string, unknown>;

	return rest;
};

/**
 * Mounts the MCP, upload and download endpoints, plus the OAuth endpoints
 * where OAuth is on, and registers the consent view. Adds the connection
 * collection and mcpx's strategy on the admin user collection, and installs the draft guard on every collection and global.
 * Checks the options against the sanitized config in `onInit`.
 */
export const mcpxPlugin = definePlugin<McpxPluginOptions>({
	slug: "@abinnovision/payloadcms-mcpx",
	order: 100,
	plugin: (args) => {
		const { config } = args;
		const options = pluginOptions(args);
		const normalized = normalizeOptions(
			config,
			options,
			BUILTIN_TOOLS.map((tool) => tool.name),
		);

		if (normalized.changes) {
			normalized.tools = [
				...normalized.tools,
				createProposeChangesTool(normalized),
			];
		}

		// The Payload instance, for code that runs outside a Payload request.
		const instance: PayloadHolder = {};
		const authlet = buildAuthlet(
			config,
			normalized,
			instance,
			options.oauth !== undefined,
		);

		const result: Config = {
			...config,
			// Registered whatever the options, so the import map Payload generates does not depend on the environment.
			admin: {
				...config.admin,
				components: {
					...config.admin?.components,
					views: {
						...config.admin?.components?.views,
						mcpxOAuthConsent: {
							path: "/mcp/authorize",
							exact: true,
							Component: {
								path: "@abinnovision/payloadcms-mcpx/admin",
								exportName: "McpxConsentView",
								serverProps: {
									loadConsent: authlet
										? createConsentLoader(config, normalized, authlet)
										: () => Promise.resolve(null),
									decideUrl: `${config.routes?.api ?? "/api"}${normalized.endpointPath}/oauth/decide`,
								},
							},
						},
					},
				},
			},
			collections: installDraftGuards([
				...withConnections(config.collections ?? [], normalized),
				createConnectionsCollection(normalized),
			]),
			globals: installGlobalDraftGuards(config.globals ?? []),
			onInit: async (payload) => {
				const late = reconcileOptions(config, payload.config, normalized);

				ensureAccessWrapped(payload, normalized);

				// Refresh tokens are single-use through the same claim as leases.
				if (normalized.oauth && leaseKvSlug(payload.config) === undefined) {
					throw new InvalidConfiguration(
						"[payloadcms-mcpx] oauth needs Payload's database KV adapter, which the config replaces.",
					);
				}

				// The apply claim is a unique-key insert into the KV.
				if (normalized.changes && leaseKvSlug(payload.config) === undefined) {
					throw new InvalidConfiguration(
						"[payloadcms-mcpx] changes needs Payload's database KV adapter, which the config replaces.",
					);
				}

				if (normalized.oauthOff !== undefined) {
					payload.logger.warn(
						`[payloadcms-mcpx] OAuth is off: ${normalized.oauthOff} Set oauth: false to silence this.`,
					);
				}

				const collected = await collectActions(payload.config, normalized);

				normalized.actions = collected.actions;

				for (const note of [
					...normalized.exposureNotes,
					...late,
					...collected.notes,
				]) {
					payload.logger.info(`[payloadcms-mcpx] ${note}`);
				}

				instance.payload = payload;
				initialized.set(payload.config, normalized);
				await config.onInit?.(payload);
			},
			endpoints: [
				...(config.endpoints ?? []),
				{
					path: normalized.endpointPath,
					method: "post",
					handler: createMcpxHandler(normalized, authlet),
				},
				{
					path: normalized.endpointPath,
					method: "get",
					handler: methodNotAllowed,
				},
				{
					path: normalized.endpointPath,
					method: "delete",
					handler: methodNotAllowed,
				},
				{
					path: `${normalized.endpointPath}/upload`,
					method: "put",
					handler: createUploadHandler(normalized),
				},
				{
					path: `${normalized.endpointPath}/file`,
					method: "get",
					handler: createDownloadHandler(normalized),
				},
				...(authlet
					? [
							...oauthEndpoints(normalized, authlet),
							decideEndpoint(normalized, authlet),
						]
					: []),
			],
		};
		const settings: Omit<McpxSettings, "mcpPath"> = {
			userCollection: normalized.userCollection,
			endpointPath: normalized.endpointPath,
		};

		// An ordinary enumerable property, so plugins that spread the config keep it.
		(result as Record<symbol, unknown>)[SETTINGS] = settings;

		return result;
	},
});
