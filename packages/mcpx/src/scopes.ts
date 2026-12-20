import type { McpxExposedEntity } from "./types.js";
import type { PayloadRequest } from "payload";

/**
 * The scopes every server knows, in canonical order.
 */
export const BUILTIN_SCOPES = [
	"read",
	"write",
	"publish",
	"delete",
	"propose",
] as const;

export type BuiltinScope = (typeof BUILTIN_SCOPES)[number];

/**
 * The pattern an app scope name must match.
 */
export const SCOPE_NAME_PATTERN = /^[a-z][a-z0-9-]*$/;

/**
 * App scopes, keyed by name, for typing {@link hasScope}. Augment it to list
 * the names passed to `mcpxPlugin({ scopes })`:
 *
 * ```ts
 * declare module "@abinnovision/payloadcms-mcpx" {
 *   interface McpxRegisteredScopes { reports: true }
 * }
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface McpxRegisteredScopes {}

type RegisteredScope = Extract<keyof McpxRegisteredScopes, string>;

// `RegisteredScope` is `never` until augmented, when `McpxScope` does not use this.
// eslint-disable-next-line @typescript-eslint/no-redundant-type-constituents
type AugmentedScope = BuiltinScope | RegisteredScope;

/**
 * A scope name: a built-in one or a registered app scope. Any string while
 * {@link McpxRegisteredScopes} is not augmented, with the built-in ones
 * suggested.
 */
export type McpxScope = keyof McpxRegisteredScopes extends never
	? BuiltinScope | (string & {})
	: AugmentedScope;

/**
 * The `scopes` option: any names while `R` is empty, else exactly the keys of
 * `R`.
 */
export type ScopesOption<R> = keyof R extends never
	? Record<string, { label: string }>
	: Record<Extract<keyof R, string>, { label: string }>;

/**
 * Every scope the server knows: the built-in ones, `propose` only where
 * `changes` is set, then the app scopes of the config.
 */
export const knownScopes = (options: {
	scopes: Record<string, unknown>;
	changes?: unknown;
}): string[] => [
	...BUILTIN_SCOPES.filter(
		(scope) => scope !== "propose" || options.changes !== undefined,
	),
	...Object.keys(options.scopes),
];

/**
 * What a connection may be granted, as the consent page and the connection
 * field offer it: `publish` and `delete` only where some exposed entity allows
 * them, `propose` only where `changes` is set, plus the app scopes by label.
 * `./admin` declares the same shape.
 */
export interface McpxScopeChoices {
	publish: boolean;
	delete: boolean;
	propose: boolean;
	apps: { name: string; label: string }[];
}

export const scopeChoices = (options: {
	collections: McpxExposedEntity[];
	globals: McpxExposedEntity[];
	scopes: Record<string, { label: string }>;
	changes?: unknown;
}): McpxScopeChoices => ({
	publish: [...options.collections, ...options.globals].some(
		(entity) => entity.publish,
	),
	delete: options.collections.some((entity) => entity.delete),
	propose: options.changes !== undefined,
	apps: Object.entries(options.scopes).map(([name, { label }]) => ({
		name,
		label,
	})),
});

/**
 * The scope names of `choices`, in canonical order.
 */
export const offeredScopes = (choices: McpxScopeChoices): string[] => [
	...BUILTIN_SCOPES.filter(
		(scope) =>
			(scope !== "publish" || choices.publish) &&
			(scope !== "delete" || choices.delete) &&
			(scope !== "propose" || choices.propose),
	),
	...choices.apps.map(({ name }) => name),
];

// What each built-in scope grants on top of itself.
const IMPLIES: Record<string, string | undefined> = {
	publish: "write",
	write: "read",
	delete: "read",
	propose: "read",
};

/**
 * The scopes in `value`, a space-separated string or a list, with their
 * implications added (`publish` grants `write`, which grants `read`; `delete`
 * and `propose` grant `read`). Names not in `known` land in `unknown` instead.
 */
export const parseScopes = (
	value: string | readonly string[],
	known: readonly string[],
): { scopes: Set<string>; unknown: string[] } => {
	const entries =
		typeof value === "string" ? value.split(/\s+/).filter(Boolean) : value;
	const scopes = new Set<string>();
	const unknown: string[] = [];

	for (const entry of entries) {
		if (!known.includes(entry)) {
			unknown.push(entry);
			continue;
		}

		for (
			let scope: string | undefined = entry;
			scope !== undefined;
			scope = IMPLIES[scope]
		) {
			scopes.add(scope);
		}
	}

	return { scopes, unknown };
};

/**
 * `scopes` space-separated: the built-in ones in canonical order, then app
 * scopes sorted by name.
 */
export const formatScopes = (scopes: ReadonlySet<string>): string => {
	const builtin: readonly string[] = BUILTIN_SCOPES;

	return [
		...BUILTIN_SCOPES.filter((scope) => scopes.has(scope)),
		...[...scopes].filter((scope) => !builtin.includes(scope)).sort(),
	].join(" ");
};

/**
 * Whether the MCP request `req` was granted `scope`. Always `false` for a
 * request that did not come through mcpx.
 */
export const hasScope = (req: PayloadRequest, scope: McpxScope): boolean =>
	req.context.mcpx?.scopes.has(scope) ?? false;

/**
 * The scopes a change set is validated, described and applied with: `scopes`
 * plus `write` and `delete` where they hold `propose`, else `scopes`. Never
 * adds `publish`. Only for a fresh request that handles a change set.
 */
export const proposalScopes = (
	scopes: Iterable<McpxScope>,
): ReadonlySet<McpxScope> => {
	const granted = new Set<McpxScope>(scopes);

	return granted.has("propose")
		? new Set<McpxScope>([...granted, "write", "delete"])
		: granted;
};
