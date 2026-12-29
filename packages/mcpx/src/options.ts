import { hasDraftsEnabled, hasLocalizeStatusEnabled } from "payload/shared";

import { fail, isPlainObject } from "./guards.js";
import { MCPX_OPERATIONS } from "./operations.js";
import { BUILTIN_SCOPES, SCOPE_NAME_PATTERN } from "./scopes.js";
import { mcpxUserCollection } from "./user-collection.js";
import { MCPX_VERSION } from "./version.js";

import type { McpxAction } from "./action.js";
import type {
	McpxAnyTool,
	McpxCollectionAccess,
	McpxExposedEntity,
	McpxPluginOptions,
	McpxSharp,
} from "./types.js";
import type {
	CollectionConfig,
	Config,
	GlobalConfig,
	SanitizedConfig,
} from "payload";

/**
 * Slug of the connection collection: one row per OAuth client or Payload
 * API key user.
 */
export const CONNECTIONS_SLUG = "mcpx-connections";
const DEFAULT_ENDPOINT_PATH = "/mcpx";
const DEFAULT_FOLDERS_SLUG = "payload-folders";
const DEFAULT_MAX_LIMIT = 25;
const DEFAULT_MAX_DEPTH = 1;
const TOOL_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9]*$/;

/**
 * The plugin options after validation and defaulting, the only shape the rest
 * of the plugin reads. Shorthands from {@link McpxPluginOptions} are expanded
 * and slugs are checked against the config, so nothing downstream handles a
 * missing collection or an implicit default.
 */
export interface NormalizedOptions {
	collections: McpxExposedEntity[];
	globals: McpxExposedEntity[];
	/**
	 * The admin user collection, which connections and OAuth act as.
	 */
	userCollection: string;
	/**
	 * The app scopes, without the built-in ones.
	 */
	scopes: Record<string, { label: string }>;
	endpointPath: string;
	limits: { maxLimit: number; maxDepth: number };
	tools: McpxAnyTool[];
	actionsEnabled: boolean;
	/**
	 * Collected at `onInit`, from the sanitized config.
	 */
	actions: McpxAction[];
	serverInfo: { name: string; version: string };
	diagnostics: boolean;
	sharp?: McpxSharp;
	/**
	 * `undefined` while OAuth is off.
	 */
	oauth: Exclude<McpxPluginOptions["oauth"], false>;
	/**
	 * Why the OAuth default is off, warned once at `onInit`.
	 */
	oauthOff?: string;
	/**
	 * `undefined` while change sets are off.
	 */
	changes?: NonNullable<McpxPluginOptions["changes"]>;
	/**
	 * Unset `collections`: every exposable collection and global is exposed.
	 */
	exposeAll: boolean;
	/**
	 * What default exposure skipped or reduced, logged once at `onInit`.
	 */
	exposureNotes: string[];
	/**
	 * The `Headers` objects the MCP endpoints built, the only ones mcpx's auth
	 * strategy answers. Held per plugin call rather than per module, so a
	 * module loaded twice cannot split it.
	 */
	marked: WeakSet<Headers>;
}

type EntityKind = "Collection" | "Global";

/*
 * Auth collections carry credentials: `useAPIKey` stores a key that decrypts on
 * read, and email or lockout state is PII either way. Refused for read too.
 */
const assertExposable = (
	kind: EntityKind,
	config: CollectionConfig | GlobalConfig,
	pluginSlugs: string[],
	foldersSlug?: string,
): void => {
	const { slug } = config;

	if (
		(slug.startsWith("payload-") && slug !== foldersSlug) ||
		(kind === "Collection" && pluginSlugs.includes(slug))
	) {
		fail(`${kind} "${slug}" cannot be exposed.`);
	}

	if ("auth" in config && config.auth) {
		fail(
			`Auth collection "${slug}" cannot be exposed. Its documents carry credentials.`,
		);
	}
};

const ACCESS_NAMES = [
	"read",
	"create",
	"update",
	"publish",
	"delete",
] as const satisfies (keyof McpxCollectionAccess)[];

// A global is a singleton: nothing creates or deletes one.
const GLOBAL_ACCESS_NAMES = ["read", "update", "publish"] as const;

// The 2.1.0 entity flags, refused with the access that replaces them.
const REMOVED_FLAGS = ["read", "write", "publish", "delete"];

// Payload 4 has no `experimental` option.
const localizesStatus = (
	root: Config,
	config: CollectionConfig | GlobalConfig,
): boolean =>
	(root as { experimental?: { localizeStatus?: boolean } }).experimental
		?.localizeStatus === true && hasLocalizeStatusEnabled(config);

// Globals have no `timestamps` option; only an explicit `false` disables them.
const timestampsOff = (config: CollectionConfig | GlobalConfig): boolean =>
	// eslint-disable-next-line @typescript-eslint/no-unnecessary-boolean-literal-compare
	"timestamps" in config && config.timestamps === false;

/*
 * `experimental.localizeStatus` makes `_status` a localized field: Payload's
 * `publishAllLocales` default flips to false and `_status` becomes a
 * locale-keyed object. A publish would cover one locale while reporting
 * success, and the tool responses model `_status` as a string. The combination
 * is refused. Without the experimental flag, `versions.drafts.localizeStatus`
 * has no effect.
 */
const assertWritable = (
	kind: EntityKind,
	root: Config,
	config: CollectionConfig | GlobalConfig,
	publish: boolean,
): void => {
	if (publish && localizesStatus(root, config)) {
		fail(
			`${kind} "${config.slug}" has versions.drafts.localizeStatus enabled, which live writes do not support yet. Set access: { publish: false } or access: { update: false }.`,
		);
	}
};

// Declared and not `false`: the value can grant something.
const declared = (value: unknown): boolean =>
	value !== undefined && value !== false;

// The `access` of an entity value, checked at runtime: only `true` or an object with `access` exposes it, so a typo never widens access.
const readAccess = (
	kind: EntityKind,
	slug: string,
	raw: unknown,
): McpxCollectionAccess => {
	const names: readonly string[] =
		kind === "Global" ? GLOBAL_ACCESS_NAMES : ACCESS_NAMES;

	if (raw === false) {
		fail(
			`${kind} "${slug}" is set to false. Remove the entry to hide the ${kind.toLowerCase()}.`,
		);
	}

	if (raw !== true && !isPlainObject(raw)) {
		fail(
			`${kind} "${slug}" has ${JSON.stringify(raw)}. Use true or { access: { ... } }.`,
		);
	}

	const settings: Record<string, unknown> = isPlainObject(raw) ? raw : {};

	for (const key of Object.keys(settings)) {
		if (REMOVED_FLAGS.includes(key)) {
			fail(
				`${kind} "${slug}" has the option "${key}", which was removed. Use access: { update: false } instead of write: false, access: { publish: false } instead of publish: false, access: { delete: true } instead of delete: true.`,
			);
		}

		if (key !== "access" && (key !== "mimeTypes" || kind === "Global")) {
			fail(
				`${kind} "${slug}" has the unknown option "${key}". ${kind === "Global" ? "The only option is access." : "The options are access and mimeTypes."}`,
			);
		}
	}

	const given = settings["access"] ?? {};

	if (!isPlainObject(given)) {
		return fail(`${kind} "${slug}" has access that is not an object.`);
	}

	for (const [name, value] of Object.entries(given)) {
		if (!names.includes(name)) {
			fail(
				`${kind} "${slug}" has the unknown access "${name}". The operations are ${names.join(", ")}.`,
			);
		}

		if (typeof value !== "boolean" && typeof value !== "function") {
			fail(
				`${kind} "${slug}" has access.${name}: ${JSON.stringify(value)}. Use a boolean or an access function.`,
			);
		}
	}

	return given;
};

/*
 * The config names the exposed entities and narrows what MCP requests may do
 * there; the scopes cap it per connection. Every operation defaults to what
 * the scopes allow, except delete, which defaults to off, and create, which
 * follows an `update: false`.
 */
const normalizeAccess = (
	kind: EntityKind,
	config: CollectionConfig | GlobalConfig,
	raw: unknown,
): Pick<
	McpxExposedEntity,
	| "access"
	| "delete"
	| "hasDrafts"
	| "hasVersions"
	| "liveWrite"
	| "publish"
	| "read"
	| "write"
> => {
	const { slug } = config;
	const access = readAccess(kind, slug, raw);
	const hasDrafts = hasDraftsEnabled(config);

	if (access.publish !== undefined && !hasDrafts) {
		fail(
			`${kind} "${slug}" has access.publish but no drafts, so there is nothing to publish.`,
		);
	}

	if (
		access.read === false &&
		(["create", "update", "delete"] as const).some((name) =>
			declared(access[name]),
		)
	) {
		fail(
			`${kind} "${slug}" has access.read: false but create, update or delete on. They need read.`,
		);
	}

	const read = access.read ?? true;
	const update = access.update ?? read !== false;
	const filled: Required<McpxCollectionAccess> = {
		read,
		create: kind === "Global" ? false : (access.create ?? update !== false),
		update,
		publish: access.publish ?? true,
		delete: kind === "Global" ? false : (access.delete ?? false),
	};
	const write = filled.update !== false;
	const create = filled.create !== false;

	return {
		access: filled,
		read: read !== false,
		write,
		// Without drafts there is nothing to publish and every write goes live.
		publish: write && filled.publish !== false && hasDrafts,
		liveWrite: (write || create) && !hasDrafts,
		hasDrafts,
		hasVersions: read !== false && Boolean(config.versions),
		delete: filled.delete !== false,
	};
};

// The `mimeTypes` of an entity value, checked at runtime like its `access`.
const readMimeTypes = (
	slug: string,
	raw: unknown,
	isUpload: boolean,
): string[] | undefined => {
	const given = isPlainObject(raw) ? raw["mimeTypes"] : undefined;

	if (given === undefined) {
		return undefined;
	}

	if (!isUpload) {
		return fail(
			`Collection "${slug}" has mimeTypes but is not an upload collection.`,
		);
	}

	if (
		!Array.isArray(given) ||
		given.length === 0 ||
		!given.every((type) => typeof type === "string" && type.includes("/"))
	) {
		return fail(
			`Collection "${slug}" has mimeTypes: ${JSON.stringify(given)}. Use a list such as ["application/pdf", "image/*"].`,
		);
	}

	return given as string[];
};

type ConfigBySlug = Map<string, CollectionConfig | GlobalConfig>;

const bySlug = (configs: (CollectionConfig | GlobalConfig)[]): ConfigBySlug =>
	new Map(configs.map((config) => [config.slug, config]));

// Payload 4 has no root `folders` option.
const foldersSlugOf = (config: Config): string | undefined => {
	const { folders } = config as { folders?: false | { slug?: string } };

	return folders === false
		? undefined
		: (folders?.slug ?? DEFAULT_FOLDERS_SLUG);
};

const normalizeEntities = (
	kind: EntityKind,
	root: Config,
	configs: ConfigBySlug,
	entries: Record<string, unknown>,
	pluginSlugs: string[],
	foldersSlug?: string,
): McpxExposedEntity[] => {
	return Object.entries(entries).flatMap(([slug, raw]): McpxExposedEntity[] => {
		if (raw === undefined) {
			return [];
		}

		/*
		 * Payload adds its internal collections after this plugin runs. The folder
		 * collection is assumed bare and checked in `reconcileOptions`.
		 */
		const config =
			configs.get(slug) ??
			(slug === foldersSlug ? { slug, fields: [] } : undefined);

		if (!config) {
			return fail(
				slug.startsWith("payload-")
					? `${kind} "${slug}" is internal to Payload and cannot be exposed.`
					: `Exposed ${kind.toLowerCase()} "${slug}" does not exist.`,
			);
		}

		assertExposable(kind, config, pluginSlugs, foldersSlug);

		const isUpload = "upload" in config && Boolean(config.upload);
		const mimeTypes = readMimeTypes(slug, raw, isUpload);
		const normalized: McpxExposedEntity = {
			slug,
			...normalizeAccess(kind, config, raw),
			isUpload,
			...(mimeTypes && { mimeTypes }),
		};

		if (slug === foldersSlug && normalized.delete) {
			fail(
				`Collection "${slug}" holds folders, whose deletes also delete their subfolders with full access. Remove access.delete.`,
			);
		}

		if (normalized.write || normalized.access.create !== false) {
			if (timestampsOff(config)) {
				fail(
					`Collection "${slug}" has timestamps disabled, which write tools need for concurrency checks.`,
				);
			}

			assertWritable(kind, root, config, normalized.publish);
		}

		return [normalized];
	});
};

// An `admin.hidden` function counts as hidden, since it cannot be decided here.
const isHidden = (config: CollectionConfig | GlobalConfig): boolean =>
	Boolean(config.admin?.hidden);

const isDefaultExposable = (
	config: CollectionConfig | GlobalConfig,
	pluginSlugs: string[],
): boolean =>
	!("auth" in config && config.auth) &&
	!isHidden(config) &&
	!config.slug.startsWith("payload-") &&
	!pluginSlugs.includes(config.slug);

/*
 * Default exposure: every exposable entity with what it supports, and no
 * delete. What mcpx cannot serve is reduced with a note instead of failing.
 */
const defaultEntries = (
	kind: EntityKind,
	root: Config,
	configs: (CollectionConfig | GlobalConfig)[],
	pluginSlugs: string[],
	notes: string[],
): Record<string, unknown> =>
	Object.fromEntries(
		configs
			.filter((config) => isDefaultExposable(config, pluginSlugs))
			.map((config) => {
				if (timestampsOff(config)) {
					notes.push(
						`${kind} "${config.slug}" has timestamps disabled, which write tools need, so it is exposed read-only.`,
					);

					return [config.slug, { access: { update: false } }];
				}

				if (localizesStatus(root, config)) {
					notes.push(
						`${kind} "${config.slug}" has versions.drafts.localizeStatus enabled, so it is exposed without publishing.`,
					);

					return [config.slug, { access: { publish: false } }];
				}

				return [config.slug, {}];
			}),
	);

/**
 * Checks the sanitized config against what {@link normalizeOptions} read from
 * the raw one. Updates the entities in place, since the endpoint handlers hold
 * them.
 */
export const reconcileOptions = (
	raw: Config,
	config: SanitizedConfig,
	options: NormalizedOptions,
): string[] => {
	const rawSlugs = new Set((raw.collections ?? []).map(({ slug }) => slug));
	const pluginSlugs = [CONNECTIONS_SLUG];
	// Exposure is fixed at plugin time, where the draft guard is installed.
	const late = options.exposeAll
		? config.collections
				.filter(
					(collection) =>
						!rawSlugs.has(collection.slug) &&
						isDefaultExposable(collection, pluginSlugs),
				)
				.map(
					({ slug }) =>
						`Collection "${slug}" was added after mcpx ran, so it is not exposed. Install mcpx after the plugin that adds it.`,
				)
		: [];

	for (const entity of options.collections) {
		const { slug } = entity;
		const collection = config.collections.find(
			(candidate) => candidate.slug === slug,
		);

		// Only the folder collection is absent from the raw config.
		if (!rawSlugs.has(slug)) {
			if (!collection) {
				fail(
					`Folder collection "${slug}" does not exist. Payload 3 adds it only where a collection has folders: true; on Payload 4, expose the collection with folders: true instead.`,
				);
			} else if (
				[
					collection.auth,
					collection.trash,
					collection.upload,
					collection.versions,
				].some(Boolean)
			) {
				fail(
					`Folder collection "${slug}" has auth, trash, upload or versions, which mcpx does not support. Remove it from collections.`,
				);
			}
		}

		// Deleting a hierarchy document also deletes its children with full access.
		if (
			entity.delete &&
			collection &&
			"hierarchy" in collection &&
			collection.hierarchy
		) {
			fail(
				`Collection "${slug}" is a folder or tag collection, whose deletes also delete their children with full access. Remove access.delete.`,
			);
		}

		// Payload 4 enables versions by default.
		entity.hasVersions = entity.read && Boolean(collection?.versions);
	}

	for (const entity of options.globals) {
		const global = config.globals.find(
			(candidate) => candidate.slug === entity.slug,
		);

		entity.hasVersions = entity.read && Boolean(global?.versions);
	}

	return late;
};

const assertUserCollection = (
	collections: ConfigBySlug,
	slug: string,
): void => {
	const collection = collections.get(slug);

	if (!collection) {
		fail(`User collection "${slug}" does not exist.`);
	} else if (!("auth" in collection && collection.auth)) {
		fail(`User collection "${slug}" is not an auth collection.`);
	}
};

// OAuth links point at `serverURL`. `undefined` where it can serve them.
const serverURLProblem = ({ serverURL }: Config): string | undefined => {
	if (!serverURL) {
		return "oauth needs serverURL, which its links and token audience use.";
	}

	// Joined with the API route, so a path or trailing slash would end up in every URL.
	if (!URL.canParse(serverURL) || new URL(serverURL).origin !== serverURL) {
		return `oauth needs serverURL to be an origin without a path or trailing slash, not "${serverURL}".`;
	}

	return undefined;
};

/*
 * An explicit object turns OAuth on and fails on a bad `serverURL`. The
 * default turns it on only where `serverURL` is fine and Payload's database
 * KV is in use, which a raw config leaves unset; otherwise it stays off with
 * a reason.
 */
const normalizeOAuth = (
	config: Config,
	oauth: unknown,
): Pick<NormalizedOptions, "oauth" | "oauthOff"> => {
	if (oauth === false) {
		return { oauth: undefined };
	}

	if (oauth !== undefined && !isPlainObject(oauth)) {
		fail("oauth must be false or an object.");
	}

	const problem = serverURLProblem(config);

	if (oauth !== undefined) {
		if (problem !== undefined) {
			fail(problem);
		}

		return { oauth: oauth as NormalizedOptions["oauth"] };
	}

	if (problem !== undefined) {
		return { oauth: undefined, oauthOff: problem };
	}

	return config.kv === undefined
		? { oauth: {} }
		: {
				oauth: undefined,
				oauthOff:
					"oauth needs Payload's database KV adapter, which config.kv replaces.",
			};
};

const normalizeChanges = (
	changes: unknown,
): Pick<NormalizedOptions, "changes"> => {
	if (changes === undefined) {
		return {};
	}

	if (!isPlainObject(changes) || typeof changes["onPropose"] !== "function") {
		fail("changes needs an onPropose function.");
	}

	return { changes: changes as NonNullable<McpxPluginOptions["changes"]> };
};

const normalizeScopes = (raw: unknown): Record<string, { label: string }> => {
	if (raw === undefined) {
		return {};
	}

	if (!isPlainObject(raw)) {
		return fail("scopes must be an object keyed by scope name.");
	}

	for (const [name, scope] of Object.entries(raw)) {
		if (BUILTIN_SCOPES.some((builtin) => builtin === name)) {
			fail(`Scope "${name}" is built in and cannot be declared.`);
		}

		if (!SCOPE_NAME_PATTERN.test(name)) {
			fail(`Scope name "${name}" must match ${SCOPE_NAME_PATTERN.source}.`);
		}

		if (
			!isPlainObject(scope) ||
			typeof scope["label"] !== "string" ||
			scope["label"] === ""
		) {
			fail(`Scope "${name}" needs a label.`);
		}
	}

	return raw as Record<string, { label: string }>;
};

const REMOVED_OPTIONS: Record<string, string> = {
	folders:
		"The folders option was removed in 3.0; expose the folder collection under collections.",
	userCollection:
		"The userCollection option was removed in 3.0; mcpx acts as the admin user collection (admin.user, else the first auth collection).",
	apiKeys:
		"The apiKeys option was removed in 3.0; new clients use Payload API keys (auth.useAPIKey on the admin user collection) or OAuth.",
	auth: "The auth option was removed in 3.0; authenticate in a Payload auth strategy that returns withMcpxAuth(user, ...).",
};

// Exactly one of `access`, or `collection` and `requires`, on an exposed collection.
const assertToolAccess = (
	tool: McpxAnyTool,
	collections: readonly { slug: string }[],
): void => {
	// Read loosely: plain JavaScript configs reach here unchecked.
	const { access, collection, requires } = tool as unknown as Record<
		string,
		unknown
	>;
	const label = `Tool "${tool.name}"`;

	if ("isEnabled" in tool) {
		fail(
			`${label} has isEnabled, which was removed. Use access: ({ req }) => ..., or collection and requires.`,
		);
	}

	if (
		access !== undefined &&
		(collection !== undefined || requires !== undefined)
	) {
		fail(`${label} declares access and collection. Use one of them.`);
	}

	if (
		access === undefined &&
		(collection === undefined || requires === undefined)
	) {
		fail(
			`${label} needs access, or collection and requires. Standalone tools must declare access, e.g. access: ({ req }) => hasScope(req, "reports").`,
		);
	}

	if (access !== undefined && typeof access !== "function") {
		fail(`${label} has access that is not a function.`);
	}

	if (
		requires !== undefined &&
		!MCPX_OPERATIONS.some((operation) => operation === requires)
	) {
		fail(
			`${label} has requires: ${JSON.stringify(requires)}. Use "read", "create", "update" or "delete".`,
		);
	}

	if (
		collection !== undefined &&
		!collections.some((entity) => entity.slug === collection)
	) {
		fail(
			`${label} is bound to ${JSON.stringify(collection)}, which mcpx does not expose.`,
		);
	}
};

const assertTools = (
	tools: McpxAnyTool[],
	reserved: readonly string[],
): void => {
	const names = new Set<string>();

	for (const tool of tools) {
		if (!TOOL_NAME_PATTERN.test(tool.name)) {
			fail(`Tool name "${tool.name}" must match ${String(TOOL_NAME_PATTERN)}.`);
		}

		if (reserved.includes(tool.name)) {
			fail(`Tool name "${tool.name}" is reserved for a builtin tool.`);
		}

		if (names.has(tool.name)) {
			fail(`Tool name "${tool.name}" is used twice.`);
		}

		names.add(tool.name);
	}
};

const normalizeLimits = (
	limits: McpxPluginOptions["limits"],
): NormalizedOptions["limits"] => {
	const maxLimit = limits?.maxLimit ?? DEFAULT_MAX_LIMIT;
	const maxDepth = limits?.maxDepth ?? DEFAULT_MAX_DEPTH;

	if (!Number.isInteger(maxLimit) || maxLimit < 1) {
		fail("limits.maxLimit must be a positive integer.");
	}

	if (!Number.isInteger(maxDepth) || maxDepth < 0) {
		fail("limits.maxDepth must be a non-negative integer.");
	}

	return { maxLimit, maxDepth };
};

/**
 * Every problem is an `InvalidConfiguration`, so it fails at startup.
 * `reservedToolNames` are the builtin tool names custom tools must not reuse.
 */
export const normalizeOptions = (
	config: Config,
	options: McpxPluginOptions,
	reservedToolNames: readonly string[],
): NormalizedOptions => {
	for (const [name, message] of Object.entries(REMOVED_OPTIONS)) {
		if (name in options) {
			fail(`${message} See docs/integration.md#upgrading-to-30`);
		}
	}

	const userCollection = mcpxUserCollection(config);
	const collectionConfigs = bySlug(config.collections ?? []);
	// The collections the plugin adds, which cannot be exposed.
	const pluginSlugs = [CONNECTIONS_SLUG];

	for (const slug of pluginSlugs) {
		if (collectionConfigs.has(slug)) {
			fail(`Collection slug "${slug}" is reserved for mcpx.`);
		}
	}

	assertUserCollection(collectionConfigs, userCollection);

	if (options.sharp !== undefined && typeof options.sharp !== "function") {
		fail("sharp is not a function. Pass the default export of sharp.");
	}

	const tools = options.tools ?? [];

	assertTools(tools, reservedToolNames);

	const exposeAll = options.collections === undefined;
	const exposureNotes: string[] = [];
	const collections = normalizeEntities(
		"Collection",
		config,
		collectionConfigs,
		options.collections ??
			defaultEntries(
				"Collection",
				config,
				config.collections ?? [],
				pluginSlugs,
				exposureNotes,
			),
		pluginSlugs,
		foldersSlugOf(config),
	);
	for (const tool of tools) {
		assertToolAccess(tool, collections);
	}

	const globalEntries =
		options.globals ??
		(exposeAll
			? defaultEntries(
					"Global",
					config,
					config.globals ?? [],
					pluginSlugs,
					exposureNotes,
				)
			: {});

	return {
		collections,
		globals: normalizeEntities(
			"Global",
			config,
			bySlug(config.globals ?? []),
			globalEntries,
			pluginSlugs,
		),
		userCollection,
		scopes: normalizeScopes(options.scopes),
		endpointPath: options.endpoint?.path ?? DEFAULT_ENDPOINT_PATH,
		limits: normalizeLimits(options.limits),
		tools,
		actionsEnabled: options.actions === true,
		actions: [],
		serverInfo: {
			name: options.serverInfo?.name ?? "payloadcms-mcpx",
			version: options.serverInfo?.version ?? MCPX_VERSION,
		},
		diagnostics: options.diagnostics ?? true,
		...(options.sharp === undefined ? {} : { sharp: options.sharp }),
		...normalizeOAuth(config, options.oauth),
		...normalizeChanges(options.changes),
		exposeAll,
		exposureNotes,
		marked: new WeakSet(),
	};
};
