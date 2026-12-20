import {
	appendVersionToQueryKey,
	combineQueries,
	executeAccess,
} from "payload";

import { isMcpxRequest } from "./request.js";
import { hasScope } from "./scopes.js";
import { hasTrashIntent } from "./write/publish-intent.js";

import type { DocumentId, EntityRef } from "./entity.js";
import type { BuiltinScope } from "./scopes.js";
import type { McpxCollectionAccess, McpxExposedEntity } from "./types.js";
import type {
	Access,
	AccessResult,
	Payload,
	PayloadRequest,
	SanitizedConfig,
} from "payload";

type AccessOperation = keyof McpxCollectionAccess;

/**
 * The scope each operation needs on an MCP request.
 */
const SCOPE_OF = {
	read: "read",
	create: "write",
	update: "write",
	publish: "publish",
	delete: "delete",
} as const satisfies Record<AccessOperation, BuiltinScope>;

// The Payload access functions mcpx wraps, and the operation each one follows.
const COLLECTION_OPERATIONS = {
	read: "read",
	readVersions: "read",
	create: "create",
	update: "update",
	validate: "update",
	delete: "delete",
} as const satisfies Record<string, AccessOperation>;

const GLOBAL_OPERATIONS = {
	read: "read",
	readVersions: "read",
	update: "update",
	validate: "update",
} as const satisfies Record<string, AccessOperation>;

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

// The trash move `deleteDocument` marks, which the `delete` scope allows.
const isTrashMove = (data: unknown): boolean =>
	hasTrashIntent(data) && Boolean(data["deletedAt"]);

// With an allowlist, a slug it does not list is denied; an unset list is empty.
const isAllowed = (req: PayloadRequest, { kind, slug }: EntityRef): boolean => {
	const allow = req.context.mcpx?.allow;

	return (
		allow === undefined ||
		(allow[kind === "collection" ? "collections" : "globals"] ?? []).includes(
			slug,
		)
	);
};

/**
 * `original` as is off MCP. On an MCP request: denied without the scope
 * `operation` needs or outside the request's allowlist, else the original
 * result narrowed by `added`. An `original` of `undefined` is Payload's
 * default, which needs a user. A marked trash move needs `delete` instead of
 * `write`.
 */
export const wrapAccess = (
	original: Access | undefined,
	operation: AccessOperation,
	added: Access | boolean,
	ref: EntityRef,
): Access => {
	const own: Access = original ?? (({ req }) => Boolean(req.user));
	const wrapped: Access = async (args) => {
		if (!isMcpxRequest(args.req)) {
			return await own(args);
		}

		const scope =
			operation === "update" && isTrashMove(args.data)
				? "delete"
				: SCOPE_OF[operation];

		if (!hasScope(args.req, scope) || !isAllowed(args.req, ref)) {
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

// The publish rule of each wrapped entity, keyed by its access object.
const publishRules = new WeakMap<object, Access>();

// Versions keep the document's fields under `version`, so a `Where` moves there.
const onVersions = (rule: Access | boolean): Access | boolean =>
	typeof rule === "boolean"
		? rule
		: async (args) => {
				const result = await rule(args);

				return typeof result === "object"
					? appendVersionToQueryKey(result)
					: result;
			};

const wrapEntity = (
	access: Record<string, Access | undefined>,
	entity: McpxExposedEntity,
	operations: Record<string, AccessOperation>,
	ref: EntityRef,
): void => {
	for (const [name, operation] of Object.entries(operations)) {
		const rule = entity.access[operation];

		access[name] = wrapAccess(
			access[name],
			operation,
			name === "readVersions" ? onVersions(rule) : rule,
			ref,
		);
	}

	// A publish is an update that also needs the `publish` scope and rule.
	publishRules.set(
		access,
		wrapAccess(access["update"], "publish", entity.access.publish, ref),
	);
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
			// Its own copy, so entities sharing one access object are wrapped apart.
			collection.access = { ...collection.access };
			wrapEntity(
				collection.access as Record<string, Access | undefined>,
				entity,
				COLLECTION_OPERATIONS,
				{ kind: "collection", slug: entity.slug },
			);
		}
	}

	for (const entity of exposure.globals) {
		const global = config.globals.find(({ slug }) => slug === entity.slug);

		if (global) {
			global.access = { ...global.access };
			wrapEntity(
				global.access as Record<string, Access | undefined>,
				entity,
				GLOBAL_OPERATIONS,
				{ kind: "global", slug: entity.slug },
			);
		}
	}
};

/**
 * Whether the request may run `operation` on the entity, or on its document
 * `id`. A `Where` must match the document, so it denies without an `id` and
 * on a global. `data` is what the write sends.
 */
export const allowsDocument = async (
	req: PayloadRequest,
	target: EntityRef & { id?: DocumentId | undefined },
	operation: AccessOperation,
	data: object = {},
): Promise<boolean> => {
	const { kind, slug, id } = target;
	const config =
		kind === "collection"
			? req.payload.collections[slug]?.config
			: req.payload.config.globals.find((global) => global.slug === slug);
	const access = config?.access as
		Record<string, Access | undefined> | undefined;
	const rule =
		operation === "publish" && access
			? publishRules.get(access)
			: access?.[operation];

	if (!rule) {
		return false;
	}

	// v4's `executeAccess` requires `slug`; v3 ignores the extra key.
	const accessArgs = {
		...(id === undefined ? {} : { id }),
		data,
		disableErrors: true,
		req,
		slug,
	};
	const result = await executeAccess(accessArgs, rule);

	if (typeof result !== "object") {
		return result;
	}

	if (kind === "global" || id === undefined) {
		return false;
	}

	const { totalDocs } = await req.payload.count({
		collection: slug,
		where: combineQueries({ id: { equals: id } }, result),
		overrideAccess: true,
		trash: true,
		req,
	});

	return totalDocs > 0;
};
