import type { McpxAction } from "./action.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type {
	CallToolResult,
	ServerNotification,
	ServerRequest,
	ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import type { CollectionSlug, GlobalSlug, PayloadRequest } from "payload";
import type { z } from "zod";

declare module "payload" {
	interface RequestContext {
		mcpx?: McpxRequestContext;
	}

	interface RegisteredPlugins {
		"@abinnovision/payloadcms-mcpx": McpxPluginOptions;
	}
}

/**
 * The authenticated user, as Payload types it on both majors.
 */
export type McpxUser = NonNullable<PayloadRequest["user"]>;

/**
 * What an entity exposes. The config names the entities that are reachable and
 * only takes capabilities away; a connection's preset decides per connection.
 * `true` is shorthand for `{}`, which exposes everything the entity supports.
 */
export interface McpxCollectionOptions {
	/**
	 * Expose `describeSchema`, `findDocuments`, `getDocument`. Default `true`.
	 */
	read?: boolean;
	/**
	 * Expose `patchDocument`, `validateDocument`, `createDocument` and
	 * `duplicateDocument`. An upload collection is created in only where MCP
	 * accepts its files, and is never duplicated. Without drafts
	 * a write changes live content. Needs `read`. Default `true` while `read` is.
	 */
	write?: boolean;
	/**
	 * Expose `publishDocument`, which promotes a draft to live content. Needs
	 * `versions.drafts` and `write`. Default `true` where the entity has drafts.
	 * `false` keeps writes as drafts and is refused where there are none.
	 */
	publish?: boolean;
	/**
	 * Expose `deleteDocument`, which deletes one document. On a collection with
	 * `trash` it moves the document to trash. Needs `read`. Default `false`.
	 */
	delete?: boolean;
}

/**
 * The same options without `delete`. A singleton, so neither `findDocuments`,
 * `createDocument` nor `deleteDocument` reaches one.
 */
export type McpxGlobalOptions = Omit<McpxCollectionOptions, "delete">;

export type McpxToolExtra = RequestHandlerExtra<
	ServerRequest,
	ServerNotification
>;

/**
 * What the config exposes, before a connection's preset narrows it. The
 * operations are the config's side of {@link McpxEntityCapabilities}: `write`
 * covers draft and live writes, and `publish` is only true where drafts exist.
 */
export interface McpxExposedEntity extends McpxEntityCapabilities {
	slug: string;
	hasDrafts: boolean;
	/**
	 * The entity has Payload `versions`, with or without drafts, and is
	 * readable. Says nothing about drafts; see `hasDrafts`.
	 */
	hasVersions: boolean;
	/**
	 * Writes go live immediately, as the entity keeps no drafts.
	 */
	liveWrite: boolean;
	/**
	 * An upload document is a file, which only an upload grant can supply.
	 */
	isUpload: boolean;
	/**
	 * Name of the entity's group in the field-keyed capability shape.
	 */
	fieldName: string;
}

/**
 * The slugs a request may read, write, publish and delete.
 */
export interface McpxScopeSlugs {
	readable: string[];
	writable: string[];
	publishable: string[];
	deletable: string[];
}

/**
 * What a tool knows about the current request.
 */
export interface McpxToolScope {
	req: PayloadRequest;
	capabilities: McpxResolvedCapabilities;
	collections: McpxScopeSlugs;
	globals: McpxScopeSlugs;
	/**
	 * `null` when localization is off.
	 */
	localization: null | { locales: string[]; defaultLocale: string };
	limits: { maxLimit: number; maxDepth: number };
	/**
	 * Whether files can be uploaded at all: the KV is database-backed.
	 */
	uploads: boolean;
	/**
	 * `null` when `diagnostics` is off.
	 */
	diagnostics: null | { name: string; version: string };
	exposure: {
		collections: McpxExposedEntity[];
		globals: McpxExposedEntity[];
		/**
		 * The endpoint actions of exposed entities. Empty while `actions` is off.
		 */
		actions: McpxAction[];
	};
}

/**
 * What every tool declares, apart from the handler.
 */
interface McpxToolBase<Shape extends z.ZodRawShape> {
	/**
	 * camelCase, unique, not one of the builtin tool names.
	 */
	name: string;
	/**
	 * Built per request so it can state what this request's writes do.
	 */
	description: string | ((scope: McpxToolScope) => string);
	/**
	 * Built per request, like `description`, when it is a function.
	 */
	annotations?:
		ToolAnnotations | ((scope: McpxToolScope) => ToolAnnotations | undefined);
	/**
	 * Awaited before every MCP request, ahead of `isEnabled`, `description`,
	 * `annotations` and `inputSchema`, so a tool can load what they read. Must
	 * be cheap once warm. A throw is logged and the request goes on, so handle
	 * failures here. Tools sharing one function run it once per request.
	 */
	prepare?: (scope: McpxToolScope) => Promise<void>;
	/**
	 * A tool that is not enabled never appears in `tools/list`. Defaults to the
	 * tool's own grant in the request's capabilities; defining it replaces that check rather
	 * than adding to it.
	 */
	isEnabled?: (scope: McpxToolScope) => boolean;
	/**
	 * Built per request so enums can be narrowed to what the request may touch.
	 * Registered strictly either way: an unknown argument is rejected by name
	 * instead of stripped.
	 */
	inputSchema?: Shape | ((scope: McpxToolScope) => z.ZodRawShape);
}

/**
 * What a handler receives.
 */
export interface McpxToolContext<Args> {
	args: Args;
	scope: McpxToolScope;
	/**
	 * Shorthand for `scope.req`.
	 */
	req: PayloadRequest;
	extra: McpxToolExtra;
}

/**
 * A tool, builtin or custom. Runs with `req.user` resolved from the request and
 * `req.context.mcpx` set. `Args` only needs stating when `inputSchema` is built
 * per request, leaving no static shape to infer from.
 */
export type McpxTool<
	Shape extends z.ZodRawShape = z.ZodRawShape,
	Args = z.infer<z.ZodObject<Shape>>,
> = McpxToolBase<Shape> & {
	/*
	 * Method syntax keeps the handler bivariant so tools with concrete
	 * argument types are assignable to `McpxTool[]`.
	 */
	// eslint-disable-next-line @typescript-eslint/method-signature-style
	handler(ctx: McpxToolContext<Args>): CallToolResult | Promise<CallToolResult>;
};

/**
 * Argument type erased, so a registry can hold tools of differing shapes.
 */
export type McpxAnyTool = McpxTool<z.ZodRawShape, never>;

/**
 * Who an MCP request acts as. Internal: hosts attach auth with `withMcpxAuth`.
 */
export interface McpxAuthResult {
	/**
	 * Must carry `collection`.
	 */
	user: McpxUser;
	/**
	 * What upload grants are bound to, matching
	 * `^[a-z][a-z0-9-]*:[A-Za-z0-9_-]+$`: `connection:<id>` for a connection.
	 */
	principal: string;
	/**
	 * The capabilities in the field-keyed shape {@link resolveCapabilities} reads.
	 */
	capabilities: unknown;
}

/**
 * The operations granted on one collection or global.
 */
export interface McpxCapabilityGrant {
	read?: boolean;
	write?: boolean;
	publish?: boolean;
	delete?: boolean;
}

/**
 * What a Payload auth strategy or a preset grants, keyed by collection slug,
 * global slug and tool name. The plugin config caps it.
 */
export interface McpxCapabilities {
	collections?: Record<string, McpxCapabilityGrant>;
	globals?: Record<string, McpxCapabilityGrant>;
	tools?: Record<string, boolean>;
}

/**
 * A named set of capabilities a connection is granted. The config caps it, and
 * the user's Payload access caps it again.
 */
export interface McpxPreset {
	label: string;
	capabilities: McpxCapabilities;
}

/**
 * Everything the plugin accepts. Every option is optional.
 *
 * A type alias rather than an interface: `definePlugin` constrains its options
 * to `Record<string, unknown>`, which interfaces do not satisfy.
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type McpxPluginOptions = {
	/**
	 * Allow-list of collections. `true` is shorthand for `{}`. Unset exposes
	 * every collection that is not an auth, hidden or internal one, with read,
	 * write and publish, plus every global that is not hidden.
	 */
	collections?: Partial<Record<CollectionSlug, McpxCollectionOptions | true>>;
	/**
	 * Allow-list of globals. `true` is shorthand for `{}`. Unset exposes no
	 * global where `collections` is set, and every global where it is not.
	 */
	globals?: Partial<Record<GlobalSlug, McpxGlobalOptions | true>>;
	/**
	 * App presets next to the built-in `read`, `write` and `everything`, keyed
	 * by a name matching `^[a-z][a-z0-9-]*$`. Connections store the name, so
	 * adding or removing one needs no migration; a connection whose preset is
	 * gone is refused.
	 */
	presets?: Record<string, McpxPreset>;
	endpoint?: {
		/**
		 * Endpoint path below the API route. Default `/mcpx`.
		 */
		path?: string;
	};
	limits?: {
		/**
		 * Upper bound for `findDocuments.limit`. Default 25.
		 */
		maxLimit?: number;
		/**
		 * Upper bound for `depth` on reads. Default 1.
		 */
		maxDepth?: number;
	};
	tools?: McpxAnyTool[];
	/**
	 * Expose collection and global endpoints annotated with `custom.mcpx`
	 * through the `runAction` tool. Default `false`.
	 */
	actions?: boolean;
	serverInfo?: { name?: string; version?: string };
	/**
	 * Expose the server version plus repository and issue links to clients. Default `true`.
	 */
	diagnostics?: boolean;
	/**
	 * Lets MCP clients connect through OAuth. Unset turns it on where
	 * `serverURL` is an origin and Payload's database KV is in use, else it
	 * stays off with one warning. An object turns it on and refuses a missing
	 * or invalid `serverURL`. `false` turns it off.
	 */
	oauth?:
		| false
		| {
				/**
				 * Seals the OAuth state. Default derived from the Payload secret.
				 */
				secret?: string;
				/**
				 * Hosts allowed to serve client metadata documents. Default any host.
				 */
				clientMetadataHosts?: string[];
		  };
};

/**
 * One entity's operations, as the config exposes them or as a request may use
 * them. Globals reuse this shape.
 */
export interface McpxEntityCapabilities {
	read: boolean;
	write: boolean;
	/**
	 * Only ever true where the config lets writes publish and drafts exist.
	 */
	publish: boolean;
	/**
	 * Always `false` on a global.
	 */
	delete: boolean;
}

/**
 * In force for one request: the plugin config and the granted capabilities
 * together.
 */
export interface McpxResolvedCapabilities {
	collections: Record<string, McpxEntityCapabilities>;
	globals: Record<string, McpxEntityCapabilities>;
	tools: Record<string, boolean>;
}

/**
 * Stamped on `req.context.mcpx`; see {@link isMcpxRequest}.
 */
export interface McpxRequestContext {
	/**
	 * What upload grants are bound to: `connection:<id>`, or
	 * the principal a Payload auth strategy attached. `undefined` for a client
	 * from `createMcpxClient`.
	 */
	principal?: string;
	capabilities: McpxResolvedCapabilities;
}
