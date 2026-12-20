export { defineMcpxTool } from "./define-tool.js";
export { CONNECTIONS_SLUG as MCPX_CONNECTIONS_SLUG } from "./options.js";
export { mcpxExposureOf, mcpxPlugin } from "./plugin.js";
export { isMcpxRequest } from "./request.js";
export { errorResult, jsonResult } from "./result.js";
export { hasScope } from "./scopes.js";
export { mcpxSettingsOf } from "./settings.js";
export { strategyAuthOf, withMcpxAuth } from "./strategy.js";
export { mcpxReadRequest } from "./tools/read-request.js";
export { slugEnum } from "./tools/shared.js";

export type { McpxActionMeta } from "./action.js";
export type { McpxOnPropose } from "./changes/protocol.js";
export type { DocumentId as McpxDocumentId } from "./entity.js";
export type { McpxOperation } from "./operations.js";
export type { McpxErrorCode } from "./result.js";
export type { McpxRegisteredScopes, McpxScope } from "./scopes.js";
export type { McpxSettings } from "./settings.js";
export type { McpxStrategyAuth } from "./strategy.js";
export type {
	McpxAccess,
	McpxAllow,
	McpxAnyTool,
	McpxCollectionAccess,
	McpxCollectionOptions,
	McpxGlobalOptions,
	McpxPluginOptions,
	McpxRequestContext,
	McpxSharp,
	McpxSharpImage,
	McpxToolSlugs,
	McpxTool,
	McpxToolContext,
	McpxToolExtra,
	McpxToolEnv,
} from "./types.js";
