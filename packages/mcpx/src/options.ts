import { InvalidConfiguration } from "payload";
import { hasDraftsEnabled, hasLocalizeStatusEnabled } from "payload/shared";

import { BUILTIN_PRESETS } from "./capabilities.js";
import { isPlainObject } from "./guards.js";
import { mcpxUserCollection } from "./user-collection.js";
import { MCPX_VERSION } from "./version.js";

import type { McpxAction } from "./action.js";
import type {
	McpxAnyTool,
	McpxExposedEntity,
	McpxPluginOptions,
	McpxPreset,
} from "./types.js";
import type {
	CollectionConfig,
	Config,
	GlobalConfig,
	SanitizedConfig,
} from "payload";

/**
 * Slug of the connection collection: one row per OAuth client, Payload API
 * key user, or migrated 2.x key.
 */
export const CONNECTIONS_SLUG = "mcpx-connections";
/**
 * Default slug of the 2.x API key collection, kept read-only until 4.0.
 */
const DEFAULT_LEGACY_API_KEYS_SLUG = "mcpx-api-keys";
/**
 * Key of the normalized options on `config.custom`, for code that runs
 * without `onInit`, such as migrations.
 */
export const MCPX_OPTIONS: unique symbol = Symbol.for(
	"@abinnovision/payloadcms-mcpx/options",
);
const DEFAULT_ENDPOINT_PATH = "/mcpx";
const DEFAULT_FOLDERS_SLUG = "payload-folders";
const DEFAULT_MAX_LIMIT = 25;
const DEFAULT_MAX_DEPTH = 1;
const TOOL_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9]*$/;
const PRESET_NAME_PATTERN = /^[a-z][a-z0-9-]*$/;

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
	 * The app presets, without the built-in ones.
	 */
	presets: Record<string, McpxPreset>;
	legacyApiKeysSlug: string;
	legacyApiKeys: McpxPluginOptions["legacyApiKeys"];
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
	/**
	 * `undefined` while OAuth is off.
	 */
	oauth: Exclude<McpxPluginOptions["oauth"], false>;
	/**
	 * Why the OAuth default is off, warned once at `onInit`.
	 */
	oauthOff?: string;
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

const fail = (message: string): never => {
	throw new InvalidConfiguration(`[payloadcms-mcpx] ${message}`);
};

/**
 * The same transform the stock MCP plugin uses to derive field names.
 */
export const toCamelCase = (value: string): string =>
	value
		.replace(/[-_\s]+(.)?/g, (_, char: string | undefined) =>
			char ? char.toUpperCase() : "",
		)
		.replace(/^(.)/, (_, char: string) => char.toLowerCase());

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

const OPTION_NAMES = ["read", "write", "publish", "delete"] as const;

// Globals cannot be deleted.
const GLOBAL_OPTION_NAMES = ["read", "write", "publish"] as const;

const REMOVED_WRITE_MODES: Record<string, string> = {
	draft: "Use { publish: false } instead.",
	live: "Writes are on by default, so remove it.",
};

// Checked at runtime too: a truthy string would otherwise count as opted in.
const readFlag = (
	kind: EntityKind,
	slug: string,
	name: string,
	value: unknown,
): boolean | undefined => {
	if (value === undefined || typeof value === "boolean") {
		return value;
	}

	const moved =
		name === "write" && typeof value === "string"
			? REMOVED_WRITE_MODES[value]
			: undefined;

	return fail(
		`${kind} "${slug}" has ${name}: ${JSON.stringify(value)}. ${moved ?? "Use true or false."}`,
	);
};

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
			`${kind} "${config.slug}" has versions.drafts.localizeStatus enabled, which live writes do not support yet. Set publish: false or write: false.`,
		);
	}
};

const normalizeDelete = (
	kind: EntityKind,
	config: CollectionConfig | GlobalConfig,
	value: unknown,
): Pick<McpxExposedEntity, "delete"> => {
	if (value === "unattended") {
		fail(
			`${kind} "${config.slug}" has delete: "unattended", which was removed in 3.0. Use delete: true.`,
		);
	}

	return { delete: readFlag(kind, config.slug, "delete", value) ?? false };
};

/*
 * The config only takes capabilities away: read, write and publish default to
 * everything the entity supports, and a publish that is defaulted but
 * unsupported is derived off rather than refused. Delete is the exception and
 * defaults to off. Version history follows read where the entity keeps
 * Payload versions. The entity value is checked at runtime: only `true` or an
 * object of the known options exposes it, so a typo or a falsy value never
 * widens access.
 */
const normalizeCapabilities = (
	kind: EntityKind,
	config: CollectionConfig | GlobalConfig,
	raw: unknown,
): Pick<
	McpxExposedEntity,
	| "delete"
	| "hasDrafts"
	| "hasVersions"
	| "liveWrite"
	| "publish"
	| "read"
	| "write"
> => {
	const { slug } = config;
	const names: readonly string[] =
		kind === "Global" ? GLOBAL_OPTION_NAMES : OPTION_NAMES;

	if (raw === false) {
		fail(
			`${kind} "${slug}" is set to false. Remove the entry to hide the ${kind.toLowerCase()}.`,
		);
	}

	if (raw !== true && !isPlainObject(raw)) {
		fail(
			`${kind} "${slug}" has ${JSON.stringify(raw)}. Use true or an object of ${names.join(", ")}.`,
		);
	}

	const settings: Record<string, unknown> = isPlainObject(raw) ? raw : {};
	const unknownKey = Object.keys(settings).find((key) => !names.includes(key));

	if (unknownKey !== undefined) {
		fail(
			`${kind} "${slug}" has the unknown option "${unknownKey}". The options are ${names.join(", ")}.`,
		);
	}

	const flag = (name: (typeof OPTION_NAMES)[number]): boolean | undefined =>
		readFlag(kind, slug, name, settings[name]);
	const read = flag("read") ?? true;
	// Writing needs reading, so a write that is defaulted follows read.
	const write = flag("write") ?? read;
	const publish = flag("publish");
	const hasDrafts = hasDraftsEnabled(config);

	if (publish === false && write && !hasDrafts) {
		fail(
			`${kind} "${slug}" has no drafts, so every write goes live. Set write: false or remove publish: false.`,
		);
	}

	if (publish === true && !hasDrafts) {
		fail(
			`${kind} "${slug}" has no drafts, so there is nothing to publish. Enable versions.drafts or remove publish: true.`,
		);
	}

	if (!read && (flag("write") === true || publish === true)) {
		fail(
			`${kind} "${slug}" has read: false but write or publish on. Writing and publishing need read.`,
		);
	}

	if (publish === true && !write) {
		fail(
			`${kind} "${slug}" has publish: true but write: false. Publishing follows write.`,
		);
	}

	const deleting = normalizeDelete(kind, config, settings["delete"]);

	if (!read && deleting.delete) {
		fail(
			`${kind} "${slug}" has read: false but delete on. Deleting needs read.`,
		);
	}

	return {
		read,
		write,
		// Without drafts there is nothing to publish and every write goes live.
		publish: write && publish !== false && hasDrafts,
		liveWrite: write && !hasDrafts,
		hasDrafts,
		hasVersions: read && Boolean(config.versions),
		...deleting,
	};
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

/*
 * `notes` is passed in default exposure, where a capability field name taken
 * twice skips the entity with a note instead of failing.
 */
const normalizeEntities = (
	kind: EntityKind,
	root: Config,
	configs: ConfigBySlug,
	entries: Record<string, unknown>,
	pluginSlugs: string[],
	foldersSlug?: string,
	notes?: string[],
): McpxExposedEntity[] => {
	// A global and a collection may share a camelCase name: separate capability groups.
	const fieldNames = new Set<string>();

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

		const normalized: McpxExposedEntity = {
			slug,
			...normalizeCapabilities(kind, config, raw),
			isUpload: "upload" in config && Boolean(config.upload),
			fieldName: toCamelCase(slug),
		};

		if (slug === foldersSlug && normalized.delete) {
			fail(
				`Collection "${slug}" holds folders, whose deletes also delete their subfolders with full access. Remove delete.`,
			);
		}

		if (normalized.write) {
			if (timestampsOff(config)) {
				fail(
					`Collection "${slug}" has timestamps disabled, which write tools need for concurrency checks.`,
				);
			}

			assertWritable(kind, root, config, normalized.publish);
		}

		if (fieldNames.has(normalized.fieldName) && notes) {
			notes.push(
				`${kind} "${slug}" is not exposed: its capability field "${normalized.fieldName}" is taken by another ${kind.toLowerCase()}.`,
			);

			return [];
		}

		if (fieldNames.has(normalized.fieldName)) {
			fail(
				`${kind} "${slug}" maps to capability field "${normalized.fieldName}", which another exposed ${kind.toLowerCase()} already uses.`,
			);
		}

		fieldNames.add(normalized.fieldName);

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

					return [config.slug, { write: false }];
				}

				if (localizesStatus(root, config)) {
					notes.push(
						`${kind} "${config.slug}" has versions.drafts.localizeStatus enabled, so it is exposed without publishing.`,
					);

					return [config.slug, { publish: false }];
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
	const pluginSlugs = [CONNECTIONS_SLUG, options.legacyApiKeysSlug];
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
				`Collection "${slug}" is a folder or tag collection, whose deletes also delete their children with full access. Remove delete.`,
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

const normalizePresets = (raw: unknown): Record<string, McpxPreset> => {
	if (raw === undefined) {
		return {};
	}

	if (!isPlainObject(raw)) {
		return fail("presets must be an object keyed by preset name.");
	}

	for (const [name, preset] of Object.entries(raw)) {
		if (!PRESET_NAME_PATTERN.test(name)) {
			fail(`Preset name "${name}" must match ${String(PRESET_NAME_PATTERN)}.`);
		}

		if (BUILTIN_PRESETS.some((builtin) => builtin === name)) {
			fail(`Preset name "${name}" is reserved for a built-in preset.`);
		}

		if (
			!isPlainObject(preset) ||
			typeof preset["label"] !== "string" ||
			preset["label"] === "" ||
			!isPlainObject(preset["capabilities"])
		) {
			fail(`Preset "${name}" needs a label and a capabilities object.`);
		}
	}

	return raw as Record<string, McpxPreset>;
};

const REMOVED_OPTIONS: Record<string, string> = {
	folders:
		"The folders option was removed in 3.0; expose the folder collection under collections.",
	userCollection:
		"The userCollection option was removed in 3.0; mcpx acts as the admin user collection (admin.user, else the first auth collection).",
	apiKeys:
		"The apiKeys option was removed in 3.0; new clients use Payload API keys (auth.useAPIKey on the admin user collection) or OAuth. Set legacyApiKeys.slug and legacyApiKeys.overrideCollection to keep the old key collection for its migration.",
	auth: "The auth option was removed in 3.0; authenticate in a Payload auth strategy that returns withMcpxAuth(user, ...).",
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
	const legacyApiKeysSlug =
		options.legacyApiKeys?.slug ?? DEFAULT_LEGACY_API_KEYS_SLUG;
	const collectionConfigs = bySlug(config.collections ?? []);
	// The collections the plugin adds, which cannot be exposed.
	const pluginSlugs = [CONNECTIONS_SLUG, legacyApiKeysSlug];

	for (const slug of pluginSlugs) {
		if (collectionConfigs.has(slug)) {
			fail(`Collection slug "${slug}" is reserved for mcpx.`);
		}
	}

	assertUserCollection(collectionConfigs, userCollection);

	const tools = options.tools ?? [];

	assertTools(tools, reservedToolNames);

	const exposeAll = options.collections === undefined;
	const exposureNotes: string[] = [];
	const notes = exposeAll ? exposureNotes : undefined;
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
		notes,
	);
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
			undefined,
			notes,
		),
		userCollection,
		presets: normalizePresets(options.presets),
		legacyApiKeysSlug,
		legacyApiKeys: options.legacyApiKeys,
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
		...normalizeOAuth(config, options.oauth),
		exposeAll,
		exposureNotes,
		marked: new WeakSet(),
	};
};
