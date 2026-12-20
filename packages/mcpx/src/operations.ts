/**
 * The Payload operations a custom tool or an action can require.
 */
export const MCPX_OPERATIONS = ["read", "create", "update", "delete"] as const;

/**
 * A Payload operation on a collection or global.
 */
export type McpxOperation = (typeof MCPX_OPERATIONS)[number];

export type McpxEntityKind = "collection" | "global";
