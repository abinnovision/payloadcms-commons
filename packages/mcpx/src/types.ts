import type { McpxAction } from "./action.js";
import type { McpxChangePhase, McpxOnPropose } from "./changes/protocol.js";
import type { McpxOperation } from "./operations.js";
import type { McpxRegisteredScopes, ScopesOption } from "./scopes.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type {
	CallToolResult,
	ServerNotification,
	ServerRequest,
	ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import type {
	Access,
	AccessResult,
	AuthCollectionSlug,
	CollectionSlug,
	GlobalSlug,
	PayloadRequest,
} from "payload";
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
 * Payload access an exposed collection adds for MCP requests, on top of the
 * connection's scopes: `read` needs the `read` scope, `create` and `update`
 * need `write`, `publish` needs `publish` and `delete` needs `delete`. Each
 * value only narrows: `false` denies, a function returning a `Where` limits
 * the documents, and `true` adds nothing. Off MCP the collection's own access
 * applies unchanged.
 */
export interface McpxCollectionAccess {
	/**
	 * `describeSchema`, `findDocuments`, `getDocument` and version history.
	 */
	read?: Access | boolean;
	/**
	 * `createDocument` and `duplicateDocument`. Defaults to `false` where
	 * `update` is `false`.
	 */
	create?: Access | boolean;
	/**
	 * `patchDocument` and `validateDocument`. Without drafts a write changes
	 * live content.
	 */
	update?: Access | boolean;
	/**
	 * `publishDocument`. `false` keeps writes as drafts; refused where the
	 * entity has no drafts.
	 */
	publish?: Access | boolean;
	/**
	 * `deleteDocument`, which moves the document to trash where the collection
	 * has `trash`. Default `false`: set it to opt in.
	 */
	delete?: Access | boolean;
}

/**
 * What an exposed collection takes. `true` is shorthand for `{}`.
 */
export interface McpxCollectionOptions {
	access?: McpxCollectionAccess;
	/**
	 * The file types MCP may send to an upload collection, e.g.
	 * `["application/pdf"]`, for a collection that sets no `upload.mimeTypes`
	 * or a longer list. mcpx checks the content against them, so only types it
	 * can recognize from the bytes are accepted.
	 */
	mimeTypes?: string[];
}

/**
 * The same options without `create` and `delete`: a global is a singleton.
 */
export interface McpxGlobalOptions {
	access?: Omit<McpxCollectionAccess, "create" | "delete">;
}

export type McpxToolExtra = RequestHandlerExtra<
	ServerRequest,
	ServerNotification
>;

/**
 * What the config exposes, before a connection's scopes narrow it. The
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
	 * The option of the same name; unset, `upload.mimeTypes` decides.
	 */
	mimeTypes?: string[];
	/**
	 * The access added for MCP requests, defaults filled in. `create` and
	 * `delete` are `false` on a global.
	 */
	access: Required<McpxCollectionAccess>;
}

/**
 * The part of a `sharp` image pipeline mcpx uses.
 */
export interface McpxSharpImage {
	rotate: () => McpxSharpImage;
	resize: (options: {
		width: number;
		height: number;
		fit: "inside";
		withoutEnlargement: boolean;
	}) => McpxSharpImage;
	jpeg: (options: { quality: number }) => McpxSharpImage;
	webp: (options: {
		quality: number;
		smartSubsample: boolean;
	}) => McpxSharpImage;
	toBuffer: () => Promise<Buffer>;
}

/**
 * The default export of `sharp`.
 */
export type McpxSharp = (input: Buffer) => McpxSharpImage;

/**
 * The slugs a request may read, create in, write, publish and delete. `writable`
 * covers existing documents; no global is creatable.
 */
export interface McpxToolSlugs<S extends string = string> {
	readable: S[];
	creatable: S[];
	writable: S[];
	publishable: S[];
	deletable: S[];
}

/**
 * What a tool knows about the current request.
 */
export interface McpxToolEnv {
	req: PayloadRequest;
	// The slug types are `string` here but not in an app with generated types.
	// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-arguments
	collections: McpxToolSlugs<CollectionSlug>;
	// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-arguments
	globals: McpxToolSlugs<GlobalSlug>;
	/**
	 * `null` when localization is off.
	 */
	localization: null | { locales: string[]; defaultLocale: string };
	limits: { maxLimit: number; maxDepth: number };
	/**
	 * Whether files can be uploaded at all: the KV is database-backed.
	 */
	uploads: boolean;
}

/**
 * The env the builtin tools see. Every tool receives the same object at
 * runtime; these fields are not part of the custom tool contract.
 */
export interface McpxBuiltinEnv extends McpxToolEnv {
	/**
	 * `null` when `diagnostics` is off.
	 */
	diagnostics: null | { name: string; version: string };
	/**
	 * Scales `getDocument` images. `null` when no `sharp` is configured.
	 */
	sharp: McpxSharp | null;
	exposure: {
		collections: McpxExposedEntity[];
		globals: McpxExposedEntity[];
		/**
		 * The endpoint actions of exposed entities whose `access` lets this
		 * request run them. Empty while `actions` is off.
		 */
		actions: McpxAction[];
		/**
		 * The custom tools of the config.
		 */
		tools: McpxAnyTool[];
	};
}

/**
 * What every tool declares, apart from the handler.
 */
export interface McpxToolBase<
	Shape extends z.ZodRawShape,
	Env extends McpxToolEnv = McpxToolEnv,
> {
	/**
	 * camelCase, unique, not one of the builtin tool names.
	 */
	name: string;
	/**
	 * Built per request so it can state what this request's writes do.
	 */
	description: string | ((env: Env) => string);
	/**
	 * Built per request, like `description`, when it is a function.
	 */
	annotations?: ToolAnnotations | ((env: Env) => ToolAnnotations | undefined);
	/**
	 * Awaited before every MCP request, ahead of `access`, `description`,
	 * `annotations` and `inputSchema`, so a tool can load what they read. Must
	 * be cheap once warm. A throw is logged and the request goes on, so handle
	 * failures here. Tools sharing one function run it once per request.
	 */
	prepare?: (env: Env) => Promise<void>;
	/**
	 * Built per request so enums can be narrowed to what the request may touch.
	 * Registered strictly either way: an unknown argument is rejected by name
	 * instead of stripped.
	 */
	inputSchema?: Shape | ((env: Env) => Shape);
}

/**
 * Access with no collection or global to name: a standalone tool's or an
 * upstream's. Payload 3 `Access` functions fit; on both majors `({ req }) => ...`
 * does.
 */
export type McpxAccess = (args: {
	req: PayloadRequest;
}) => AccessResult | Promise<AccessResult>;

/**
 * Who sees a custom tool: a standalone tool declares `access`, a tool bound
 * to a collection declares `collection` and `requires`.
 */
export type McpxToolAccess =
	| {
			/**
			 * The tool appears in `tools/list` only where this returns `true`;
			 * a `Where` counts as denied.
			 */
			access: McpxAccess;
			collection?: never;
			requires?: never;
	  }
	| {
			access?: never;
			/**
			 * The tool appears in `tools/list` where `requires` is not denied on
			 * this collection for the request.
			 */
			collection: CollectionSlug;
			requires: McpxOperation;
	  };

/**
 * What a handler receives.
 */
export interface McpxToolContext<Args, Env extends McpxToolEnv = McpxToolEnv> {
	args: Args;
	env: Env;
	/**
	 * Shorthand for `env.req`.
	 */
	req: PayloadRequest;
	extra: McpxToolExtra;
}

/**
 * The handler of a tool. Method syntax keeps it bivariant so tools with
 * concrete argument types are assignable to `McpxAnyTool[]`.
 */
export interface McpxToolHandler<Args, Env extends McpxToolEnv = McpxToolEnv> {
	// eslint-disable-next-line @typescript-eslint/method-signature-style
	handler(
		ctx: McpxToolContext<Args, Env>,
	): CallToolResult | Promise<CallToolResult>;
}

/**
 * A custom tool. Runs with `req.user` resolved from the request and
 * `req.context.mcpx` set. `Args` only needs stating when `inputSchema` erases
 * to `z.ZodRawShape`, leaving no static shape to infer from.
 */
export type McpxTool<
	Shape extends z.ZodRawShape = z.ZodRawShape,
	Args = z.infer<z.ZodObject<Shape>>,
> = McpxToolBase<Shape> & McpxToolAccess & McpxToolHandler<Args>;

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
	 * The granted scopes, implications expanded.
	 */
	scopes: ReadonlySet<string>;
	/**
	 * Slugs a strategy limits the request to.
	 */
	allow?: McpxAllow;
}

/**
 * The collections `collections` may list: no auth collection, no
 * `payload-*` one except `payload-folders`, and not the connection collection.
 * Any string without generated types.
 */
/* eslint-disable @typescript-eslint/no-redundant-type-constituents, @typescript-eslint/no-duplicate-type-constituents -- `CollectionSlug` is `string` in this package, not in an app with generated types. */
export type McpxExposableSlug = string extends CollectionSlug
	? string
	: | Exclude<
				CollectionSlug,
				AuthCollectionSlug | `payload-${string}` | "mcpx-connections"
		  >
		| Extract<CollectionSlug, "payload-folders">;
/* eslint-enable @typescript-eslint/no-redundant-type-constituents, @typescript-eslint/no-duplicate-type-constituents */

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
	 * every collection that is not an auth, hidden or internal one, plus every
	 * global that is not hidden.
	 */
	collections?: Partial<
		Record<McpxExposableSlug, McpxCollectionOptions | true>
	>;
	/**
	 * Allow-list of globals. `true` is shorthand for `{}`. Unset exposes no
	 * global where `collections` is set, and every global where it is not.
	 */
	globals?: Partial<Record<GlobalSlug, McpxGlobalOptions | true>>;
	/**
	 * App scopes next to the built-in `read`, `write`, `publish` and `delete`,
	 * keyed by a name matching `^[a-z][a-z0-9-]*$`. Tools check them with
	 * `hasScope`.
	 */
	scopes?: ScopesOption<McpxRegisteredScopes>;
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
	 * The `sharp` import that scales the images `getDocument` shows. Default the
	 * `sharp` of the Payload 3 config. Payload 4 has none, so pass the one you
	 * give `sharpTransformer`. Without it, the original is shown when it is
	 * small enough.
	 */
	sharp?: McpxSharp;
	/**
	 * Turns on change sets: the `propose` scope, the `proposeChanges` tool and
	 * the `./changes` API. `onPropose` receives each valid set and returns the
	 * id it is stored under. Needs Payload's database KV, which holds the
	 * apply claim.
	 */
	changes?: { onPropose: McpxOnPropose };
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
 * Stamped on `req.context.mcpx`; see {@link isMcpxRequest}.
 */
export interface McpxRequestContext {
	/**
	 * What upload grants are bound to: `connection:<id>`, or
	 * the principal a Payload auth strategy attached. `undefined` for a client
	 * from `createMcpxClient`.
	 */
	principal?: string;
	/**
	 * The granted scopes, implications expanded; see `hasScope`.
	 */
	scopes: ReadonlySet<string>;
	/**
	 * Slugs the request is limited to; see {@link McpxAllow}.
	 */
	allow?: McpxAllow;
	/**
	 * Set while mcpx validates, describes or applies a change set. On those
	 * requests `propose` also grants `write` and `delete`.
	 */
	change?: McpxChangePhase;
	/**
	 * The sink of a `createMcpxClient` client, replacing the plugin's.
	 */
	onPropose?: McpxOnPropose;
	/**
	 * Stamped as `origin.context` on the change sets of a `createMcpxClient`
	 * client.
	 */
	context?: Readonly<Record<string, string>>;
}

/**
 * Slugs a request is limited to, per namespace. Every exposed slug it does
 * not list is denied, in both namespaces: an unset list counts as empty.
 * Server-side only: strategies and `createMcpxClient` set it, OAuth never does.
 */
export interface McpxAllow {
	collections?: readonly CollectionSlug[];
	globals?: readonly GlobalSlug[];
}
