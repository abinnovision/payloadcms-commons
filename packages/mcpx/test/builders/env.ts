import { buildScope } from "../../src/endpoint/handler.js";
import { BUILTIN_SCOPES, parseScopes } from "../../src/scopes.js";

import type { NormalizedOptions } from "../../src/options.js";
import type { McpxExposedEntity, McpxBuiltinEnv } from "../../src/types.js";
import type { PayloadRequest, SanitizedConfig } from "payload";

/**
 * An exposed collection or global, readable and drafting unless overridden.
 */
export const entity = (
	slug: string,
	overrides: Partial<McpxExposedEntity> = {},
): McpxExposedEntity => ({
	slug,
	read: true,
	write: true,
	publish: false,
	liveWrite: false,
	hasDrafts: true,
	hasVersions: overrides.hasDrafts ?? true,
	delete: false,
	isUpload: false,
	access: {
		read: true,
		create: true,
		update: true,
		publish: true,
		delete: false,
	},
	...overrides,
});

/**
 * The env the endpoint builds for `scopes`, implications expanded, capped by
 * the options, with the locales taken from `config` when it has any.
 */
export const scopeFor = (
	options: Partial<NormalizedOptions>,
	scopes: string[],
	config?: SanitizedConfig,
): McpxBuiltinEnv => {
	const resolved = {
		collections: [],
		globals: [],
		tools: [],
		actions: [],
		limits: { maxLimit: 25, maxDepth: 1 },
		...options,
	};
	const normalized = resolved as NormalizedOptions;
	const req = {
		payload: {
			config: config ?? {},
			collections: Object.fromEntries(
				(config?.collections ?? []).map((entry) => [
					entry.slug,
					{ config: entry },
				]),
			),
		},
	} as unknown as PayloadRequest;

	return buildScope(
		req,
		normalized,
		parseScopes(scopes, BUILTIN_SCOPES).scopes,
	);
};
