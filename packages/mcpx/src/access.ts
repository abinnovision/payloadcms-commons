import { combineQueries } from "payload";

import { isMcpxRequest } from "./request.js";
import { hasScope } from "./scopes.js";

import type { McpxCollectionAccess, McpxExposedEntity } from "./types.js";
import type { Access, AccessResult, Payload, SanitizedConfig } from "payload";

type McpxOperation = keyof McpxCollectionAccess;

/**
 * The scope each operation needs on an MCP request.
 */
const SCOPE_OF = {
	read: "read",
	create: "write",
	update: "write",
	publish: "publish",
	delete: "delete",
} as const satisfies Record<McpxOperation, string>;

// The Payload access functions mcpx wraps, and the operation each one follows.
const COLLECTION_OPERATIONS = {
	read: "read",
	readVersions: "read",
	create: "create",
	update: "update",
	delete: "delete",
} as const satisfies Record<string, McpxOperation>;

const GLOBAL_OPERATIONS = {
	read: "read",
	readVersions: "read",
	update: "update",
} as const satisfies Record<string, McpxOperation>;

/**
 * Both results at once: `false` wins, `true` adds nothing, and two `Where`s
 * are joined with `and`.
 */
export const combineAccess = (
	left: AccessResult,
	right: AccessResult,
): AccessResult => {
	if (left === false || right === false) {
		return false;
	}

	if (left === true) {
		return right;
	}

	return right === true ? left : combineQueries(left, right);
};

/**
 * `original` as is off MCP. On an MCP request: denied without the scope
 * `operation` needs, else the original result narrowed by `added`. An
 * `original` of `undefined` is Payload's default, which needs a user.
 */
export const wrapAccess = (
	original: Access | undefined,
	operation: McpxOperation,
	added: Access | boolean,
): Access => {
	const own: Access = original ?? (({ req }) => Boolean(req.user));
	const wrapped: Access = async (args) => {
		if (!isMcpxRequest(args.req)) {
			return await own(args);
		}

		if (!hasScope(args.req, SCOPE_OF[operation])) {
			return false;
		}

		const result = (await own(args)) || false;
		const narrowed =
			typeof added === "boolean" ? added : (await added(args)) || false;

		return combineAccess(result, narrowed);
	};

	// Payload 4 marks an inherited `readVersions` with a symbol it reads at runtime.
	for (const key of Object.getOwnPropertySymbols(own)) {
		Object.defineProperty(
			wrapped,
			key,
			Object.getOwnPropertyDescriptor(own, key) as PropertyDescriptor,
		);
	}

	return wrapped;
};

const wrapEntity = (
	access: Record<string, Access | undefined>,
	entity: McpxExposedEntity,
	operations: Record<string, McpxOperation>,
): void => {
	for (const [name, operation] of Object.entries(operations)) {
		access[name] = wrapAccess(
			access[name],
			operation,
			entity.access[operation],
		);
	}
};

const wrapped = new WeakSet<SanitizedConfig>();

/**
 * Wraps the access of every exposed collection and global on `payload`'s
 * sanitized config, once per config: a config swapped in by a dev reload is
 * wrapped on its first call.
 */
export const ensureAccessWrapped = (
	payload: Payload,
	exposure: { collections: McpxExposedEntity[]; globals: McpxExposedEntity[] },
): void => {
	const { config } = payload;

	if (wrapped.has(config)) {
		return;
	}

	wrapped.add(config);

	for (const entity of exposure.collections) {
		const collection = config.collections.find(
			({ slug }) => slug === entity.slug,
		);

		if (collection) {
			wrapEntity(
				collection.access as Record<string, Access | undefined>,
				entity,
				COLLECTION_OPERATIONS,
			);
		}
	}

	for (const entity of exposure.globals) {
		const global = config.globals.find(({ slug }) => slug === entity.slug);

		if (global) {
			wrapEntity(
				global.access as Record<string, Access | undefined>,
				entity,
				GLOBAL_OPERATIONS,
			);
		}
	}
};
