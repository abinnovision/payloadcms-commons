import { isPlainObject, ownValue, propOf } from "./guards.js";

import type { NormalizedOptions } from "./options.js";
import type {
	McpxCapabilities,
	McpxCapabilityGrant,
	McpxEntityCapabilities,
	McpxExposedEntity,
	McpxResolvedCapabilities,
	McpxScopeSlugs,
} from "./types.js";

/*
 * The operations a collection or global can expose. Each follows the one it
 * `requires`, which the resolve loops depend on.
 */
const CAPABILITY_OPERATIONS = [
	{ id: "read" },
	{ id: "write", requires: "read" },
	{ id: "publish", requires: "write" },
	{ id: "delete", requires: "read" },
] as const;

type CapabilityOperation = (typeof CAPABILITY_OPERATIONS)[number]["id"];

/**
 * The ids of the operations, prerequisites first.
 */
export const OPERATION_IDS = CAPABILITY_OPERATIONS.map(({ id }) => id);

// What an operation depends on; a grant whose prerequisite is off is discarded.
const requiresOf = (
	operation: CapabilityOperation,
): CapabilityOperation | undefined => {
	const found = CAPABILITY_OPERATIONS.find(
		(candidate) => candidate.id === operation,
	);

	return found && "requires" in found ? found.requires : undefined;
};

const flag = (group: unknown, name: string): boolean =>
	isPlainObject(group) && group[name] === true;

/**
 * Capabilities in force for a request: the plugin config decides what can
 * exist, the granted capabilities in the field-keyed shape decide what does. A
 * missing grant is `false`.
 */
export const resolveCapabilities = (
	options: NormalizedOptions,
	capabilities: unknown,
): McpxResolvedCapabilities => {
	const groupOf = (name: string): unknown =>
		isPlainObject(capabilities) ? capabilities[name] : undefined;

	const resolveEntities = (
		entities: McpxExposedEntity[],
		namespaceGroup: unknown,
	): Record<string, McpxEntityCapabilities> => {
		const resolved: Record<string, McpxEntityCapabilities> = {};

		for (const entity of entities) {
			const group = isPlainObject(namespaceGroup)
				? namespaceGroup[entity.fieldName]
				: undefined;

			/*
			 * Writing extends reading: a write-only connection could not learn the schema or
			 * find an id, and its patch errors would leak what it may not read. Each
			 * operation also needs the one it `requires`, so publishing needs
			 * writing and deleting needs reading. The config must expose the
			 * operation and the grant must name it.
			 */
			const granted: McpxEntityCapabilities = {
				read: false,
				write: false,
				publish: false,
				delete: false,
			};

			for (const { id } of CAPABILITY_OPERATIONS) {
				const needs = requiresOf(id);

				granted[id] =
					entity[id] &&
					flag(group, id) &&
					(needs === undefined || granted[needs]);
			}

			resolved[entity.slug] = granted;
		}

		return resolved;
	};

	const toolsGroup = groupOf("tools");
	const tools: McpxResolvedCapabilities["tools"] = {};

	for (const tool of options.tools) {
		tools[tool.name] = flag(toolsGroup, tool.name);
	}

	return {
		collections: resolveEntities(options.collections, groupOf("collections")),
		globals: resolveEntities(options.globals, groupOf("globals")),
		tools,
	};
};

/*
 * The Payload operation each capability needs. Writes and publishes update a
 * document, or a draft of it; a delete deletes it.
 */
const PERMISSION_OF = {
	read: "read",
	write: "update",
	publish: "update",
	delete: "delete",
} as const satisfies Record<CapabilityOperation, string>;

// Payload keeps a query constraint as `{ permission: true, where }`.
const isPermitted = (permission: unknown): boolean =>
	permission === true || propOf(permission, "permission") === true;

/**
 * Drops every capability whose Payload operation the user's access denies
 * on the entity. A query constraint counts as allowed, since execution still
 * applies it. A capability whose prerequisite is dropped is dropped too.
 */
export const narrowToPermissions = (
	capabilities: McpxResolvedCapabilities,
	// Typed loosely: Payload's types omit the constrained form.
	permissions: {
		collections?: Record<string, object>;
		globals?: Record<string, object>;
	},
): McpxResolvedCapabilities => {
	const narrow = (
		entries: Record<string, McpxEntityCapabilities>,
		allowed: Record<string, object> | undefined,
	): Record<string, McpxEntityCapabilities> =>
		Object.fromEntries(
			Object.entries(entries).map(([slug, granted]) => {
				const permitted = ownValue(allowed, slug);
				const narrowed = { ...granted };

				for (const { id } of CAPABILITY_OPERATIONS) {
					const needs = requiresOf(id);

					narrowed[id] =
						granted[id] &&
						isPermitted(propOf(permitted, PERMISSION_OF[id])) &&
						(needs === undefined || narrowed[needs]);
				}

				return [slug, narrowed];
			}),
		);

	return {
		...capabilities,
		collections: narrow(capabilities.collections, permissions.collections),
		globals: narrow(capabilities.globals, permissions.globals),
	};
};

// Slug-keyed grants re-keyed by field name.
const storedGroup = (
	entities: McpxExposedEntity[],
	granted: Record<string, McpxCapabilityGrant> | undefined,
): Record<string, unknown> =>
	Object.fromEntries(
		entities.map((entity) => {
			const operations = ownValue(granted, entity.slug);

			return [
				entity.fieldName,
				{
					read: operations?.read,
					write: operations?.write,
					publish: operations?.publish,
					delete: operations?.delete,
				},
			];
		}),
	);

/**
 * Slug-keyed grants re-keyed by field name, for
 * {@link resolveCapabilities}.
 */
export const storedCapabilities = (
	options: NormalizedOptions,
	granted: McpxCapabilities,
): Record<string, unknown> => ({
	collections: storedGroup(options.collections, granted.collections),
	globals: storedGroup(options.globals, granted.globals),
	tools: granted.tools,
});

/**
 * The names of the built-in presets, which app presets may not reuse.
 */
export const BUILTIN_PRESETS = ["read", "write", "everything"] as const;

// The built-in presets: `read` reads, `write` adds write and publish, `everything` adds delete and every tool.
const builtinPreset = (
	options: NormalizedOptions,
	name: (typeof BUILTIN_PRESETS)[number],
): McpxCapabilities => {
	const writing = name !== "read";
	const grant: McpxCapabilityGrant = {
		read: true,
		write: writing,
		publish: writing,
		delete: name === "everything",
	};
	const all = (entities: McpxExposedEntity[]) =>
		Object.fromEntries(entities.map(({ slug }) => [slug, grant]));

	return {
		collections: all(options.collections),
		globals: all(options.globals),
		tools: Object.fromEntries(
			options.tools.map(({ name: tool }) => [tool, name === "everything"]),
		),
	};
};

/**
 * The field-keyed capabilities of the preset `name`, built-in or from the
 * config, for {@link resolveCapabilities}, which caps it by the config.
 * `undefined` for a name the config does not define.
 */
export const presetCapabilities = (
	options: NormalizedOptions,
	name: unknown,
): Record<string, unknown> | undefined => {
	if (typeof name !== "string") {
		return undefined;
	}

	const builtin = BUILTIN_PRESETS.find((candidate) => candidate === name);
	const capabilities = builtin
		? builtinPreset(options, builtin)
		: ownValue(options.presets, name)?.capabilities;

	return capabilities && storedCapabilities(options, capabilities);
};

/**
 * The names a connection's preset may take, with their labels: the built-in
 * presets first, then the config's.
 */
export const presetChoices = (
	options: NormalizedOptions,
): { name: string; label: string }[] => [
	...BUILTIN_PRESETS.map((name) => ({
		name,
		label: `${name.charAt(0).toUpperCase()}${name.slice(1)}`,
	})),
	...Object.entries(options.presets).map(([name, { label }]) => ({
		name,
		label,
	})),
];

/**
 * The slugs tools use to narrow their enums. Taken from the output of
 * {@link resolveCapabilities}, so config and grant are already applied.
 */
export const scopeSlugs = (
	entries: Record<string, McpxEntityCapabilities>,
): McpxScopeSlugs => {
	const slugsWith = (operation: CapabilityOperation): string[] =>
		Object.entries(entries)
			.filter(([, value]) => value[operation])
			.map(([slug]) => slug);

	return {
		readable: slugsWith("read"),
		writable: slugsWith("write"),
		publishable: slugsWith("publish"),
		deletable: slugsWith("delete"),
	};
};
