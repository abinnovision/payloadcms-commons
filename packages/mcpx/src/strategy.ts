import type { McpxScope } from "./scopes.js";
import type { McpxAllow } from "./types.js";

// A symbol cannot come from a database row or JSON, so stored data cannot forge it.
const AUTH = Symbol.for("@abinnovision/payloadcms-mcpx/auth");

/**
 * The format of a principal a strategy attaches, `<source>:<id>`. The
 * `connection:` source is mcpx's own and refused from a strategy.
 */
export const STRATEGY_PRINCIPAL = /^[a-z][a-z0-9-]*:[A-Za-z0-9_-]+$/;

/** Whether `value` is a principal in the {@link STRATEGY_PRINCIPAL} format. */
export const isStrategyPrincipal = (value: unknown): value is string =>
	typeof value === "string" && STRATEGY_PRINCIPAL.test(value);

/**
 * What a Payload auth strategy hands to mcpx with its user.
 */
export interface McpxStrategyAuth {
	/**
	 * What upload grants are bound to, such as
	 * `my-agent:42`. Must match {@link STRATEGY_PRINCIPAL}.
	 */
	principal: string;
	/**
	 * The granted scopes; implied ones are added. Names the server does not
	 * know are dropped, and auth without a known scope is refused.
	 */
	scopes: readonly McpxScope[];
	/**
	 * Limits the request to these exposed slugs; every slug not listed is
	 * denied, in both namespaces. A slug mcpx does not expose refuses the auth.
	 */
	allow?: McpxAllow;
}

/**
 * Returns `user` with MCP auth attached, for a Payload auth strategy to
 * return. The MCP endpoint then acts as that user with `scopes`, capped by
 * the plugin config. A copy keeps the attachment, JSON serialisation drops it.
 */
export const withMcpxAuth = <User extends object>(
	user: User,
	auth: McpxStrategyAuth,
): User => ({ ...user, [AUTH]: auth });

/**
 * The auth a strategy attached to `user` with {@link withMcpxAuth}, or
 * `undefined`. Only server code can attach it, so its presence marks a
 * request that carries MCP scopes.
 */
export const strategyAuthOf = (user: unknown): McpxStrategyAuth | undefined =>
	typeof user === "object" && user !== null
		? (user as { [AUTH]?: McpxStrategyAuth })[AUTH]
		: undefined;
