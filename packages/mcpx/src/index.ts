export { defineMcpxTool } from "./define-tool.js";
export { CONNECTIONS_SLUG as MCPX_CONNECTIONS_SLUG } from "./options.js";
export { mcpxExposureOf, mcpxPlugin } from "./plugin.js";
export { isMcpxRequest } from "./request.js";
export { errorResult, jsonResult } from "./result.js";
export { hasScope } from "./scopes.js";
export { strategyAuthOf, withMcpxAuth } from "./strategy.js";
export { mcpxReadRequest } from "./tools/read-request.js";
export { mcpxUserCollection } from "./user-collection.js";

export type { McpxActionMeta } from "./action.js";
export type {
	McpxChangePhase,
	McpxChangeSet,
	McpxOnPropose,
} from "./changes/protocol.js";
export type { DocumentId as McpxDocumentId } from "./entity.js";
export type { McpxRegisteredScopes, McpxScope } from "./scopes.js";
export type { McpxStrategyAuth } from "./strategy.js";
export type {
	McpxAccess,
	McpxAllow,
	McpxAnyTool,
	McpxCollectionAccess,
	McpxCollectionOptions,
	McpxEntityCapabilities,
	McpxExposedEntity,
	McpxGlobalOptions,
	McpxPluginOptions,
	McpxRequestContext,
	McpxToolSlugs,
	McpxTool,
	McpxToolContext,
	McpxToolExtra,
	McpxToolEnv,
} from "./types.js";
