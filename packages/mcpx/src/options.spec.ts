import { sqliteAdapter } from "@payloadcms/db-sqlite";
import { describe, expect, it } from "vitest";

import { normalizeOptions, reconcileOptions, toCamelCase } from "./options.js";
import { BUILTIN_TOOLS } from "./tools/builtin.js";
import {
	pages,
	posts,
	snippets,
	tags,
	users,
} from "../test/fixtures/collections.js";
import { banner, siteSettings } from "../test/fixtures/globals.js";

import type { McpxPluginOptions } from "./types.js";
import type {
	CollectionConfig,
	Config,
	GlobalConfig,
	SanitizedConfig,
} from "payload";

const rawConfig = (
	collections: CollectionConfig[] = [users, pages, posts, tags],
	globals: GlobalConfig[] = [siteSettings, banner],
): Config => ({
	secret: "secret",
	db: sqliteAdapter({ client: { url: ":memory:" } }),
	collections,
	globals,
});

const normalize = (options: McpxPluginOptions, config = rawConfig()) =>
	normalizeOptions(
		config,
		options,
		BUILTIN_TOOLS.map((tool) => tool.name),
	);

describe("toCamelCase", () => {
	it("camel cases slugs", () => {
		expect(toCamelCase("my-pages")).toBe("myPages");
		expect(toCamelCase("Pages")).toBe("pages");
		expect(toCamelCase("short_links")).toBe("shortLinks");
	});
});

describe("normalizeOptions", () => {
	it("applies defaults", () => {
		const normalized = normalize({ collections: { pages: true } });

		expect(normalized).toMatchObject({
			legacyApiKeysSlug: "mcpx-api-keys",
			endpointPath: "/mcpx",
			limits: { maxLimit: 25, maxDepth: 1 },
			userCollection: "users",
			presets: {},
			tools: [],
			exposeAll: false,
		});
		expect(normalized.serverInfo.name).toBe("payloadcms-mcpx");
		expect(normalized.diagnostics).toBe(true);
	});

	it("respects diagnostics: false", () => {
		expect(
			normalize({ collections: { pages: true }, diagnostics: false })
				.diagnostics,
		).toBe(false);
	});

	it("refuses an unknown collection", () => {
		expect(() => normalize({ collections: { nope: true } })).toThrow(
			/"nope" does not exist/,
		);
	});

	describe("true", () => {
		it("exposes everything an entity with drafts supports", () => {
			expect(normalize({ collections: { pages: true } }).collections).toEqual([
				{
					slug: "pages",
					read: true,
					write: true,
					publish: true,
					liveWrite: false,
					hasDrafts: true,
					hasVersions: true,
					delete: false,
					isUpload: false,
					fieldName: "pages",
				},
			]);
		});

		it("exposes a live write on an entity without drafts", () => {
			expect(normalize({ collections: { tags: true } }).collections).toEqual([
				{
					slug: "tags",
					read: true,
					write: true,
					publish: false,
					liveWrite: true,
					hasDrafts: false,
					hasVersions: false,
					delete: false,
					isUpload: false,
					fieldName: "tags",
				},
			]);
		});

		it("is the same as an empty object", () => {
			expect(normalize({ collections: { pages: {} } })).toEqual(
				normalize({ collections: { pages: true } }),
			);
		});

		it("derives hasVersions from the Payload versions of the entity", () => {
			expect(
				normalize({ collections: { pages: true } }, rawConfig([users, pages]))
					.collections[0],
			).toMatchObject({ hasDrafts: true, hasVersions: true });
			expect(
				normalize(
					{ collections: { snippets: true } },
					rawConfig([users, snippets]),
				).collections[0],
			).toMatchObject({ hasDrafts: false, hasVersions: true });
			expect(
				normalize({ collections: { tags: true } }).collections[0],
			).toMatchObject({ hasVersions: false });
		});

		it("leaves versions off, without an error, when read is off", () => {
			expect(
				normalize(
					{ collections: { snippets: { read: false } } },
					rawConfig([users, snippets]),
				).collections[0],
			).toMatchObject({ read: false, hasVersions: false });
		});

		it("exposes an upload collection, which still counts as writable", () => {
			const media: CollectionConfig = {
				slug: "media",
				upload: true,
				versions: { drafts: true },
				fields: [{ name: "alt", type: "text" }],
			};

			expect(
				normalize({ collections: { media: true } }, rawConfig([users, media]))
					.collections,
			).toEqual([
				{
					slug: "media",
					read: true,
					write: true,
					publish: true,
					liveWrite: false,
					hasDrafts: true,
					hasVersions: true,
					delete: false,
					isUpload: true,
					fieldName: "media",
				},
			]);
		});

		it("exposes a global the same way", () => {
			expect(
				normalize({
					collections: {},
					globals: { "site-settings": true, banner: true },
				}).globals,
			).toEqual([
				{
					slug: "site-settings",
					read: true,
					write: true,
					publish: true,
					liveWrite: false,
					hasDrafts: true,
					hasVersions: true,
					delete: false,
					isUpload: false,
					fieldName: "siteSettings",
				},
				{
					slug: "banner",
					read: true,
					write: true,
					publish: false,
					liveWrite: true,
					hasDrafts: false,
					hasVersions: false,
					delete: false,
					isUpload: false,
					fieldName: "banner",
				},
			]);
		});
	});

	describe("the options", () => {
		it("takes read: false away", () => {
			expect(
				normalize({ collections: { pages: { read: false } } }).collections[0],
			).toMatchObject({ read: false, write: false });
		});

		it("takes write: false away", () => {
			expect(
				normalize({ collections: { pages: { write: false } } }).collections[0],
			).toMatchObject({ write: false });
		});

		it("takes publish: false away", () => {
			expect(
				normalize({ collections: { pages: { publish: false } } })
					.collections[0],
			).toMatchObject({
				write: true,
				publish: false,
				liveWrite: false,
				hasDrafts: true,
			});
		});

		it("leaves delete off unless it is set", () => {
			const normalized = normalize({
				collections: { pages: true, tags: { delete: true } },
			});

			expect(normalized.collections.map((entry) => entry.delete)).toEqual([
				false,
				true,
			]);
		});

		it("keeps drafts apart from the version history", () => {
			expect(
				normalize({ collections: { pages: { publish: false } } })
					.collections[0],
			).toMatchObject({ hasDrafts: true, hasVersions: true });
		});

		it("lets publish: false stand with write: false on an entity without drafts", () => {
			expect(
				normalize({ collections: { tags: { write: false, publish: false } } })
					.collections[0],
			).toMatchObject({
				write: false,
				publish: false,
				liveWrite: false,
				hasDrafts: false,
			});
		});

		it("ignores publish when write is off", () => {
			expect(
				normalize({ collections: { pages: { write: false, publish: false } } })
					.collections[0],
			).toMatchObject({ write: false });
		});

		it.each([
			["write: true", { write: true }],
			["publish: true", { publish: true }],
			["delete: true", { delete: true }],
		])("refuses read: false with %s", (_name, extra) => {
			expect(() =>
				normalize({ collections: { pages: { read: false, ...extra } } }),
			).toThrow(/read: false/);
		});
	});

	describe("the write flags", () => {
		const off = { write: false, publish: false, liveWrite: false };
		const drafted = { write: true, publish: false, liveWrite: false };
		const published = { write: true, publish: true, liveWrite: false };
		const live = { write: true, publish: false, liveWrite: true };

		it.each([
			["tags", { write: false }, off],
			["pages", { write: false }, off],
			["pages", {}, published],
			["pages", { publish: false }, drafted],
			["tags", {}, live],
		] as const)("maps %s with %j to %j", (slug, settings, expected) => {
			expect(
				normalize({ collections: { [slug]: settings } }).collections[0],
			).toMatchObject(expected);
		});

		it("maps a global the same way", () => {
			const flags = (global: string, settings: object) =>
				normalize({ collections: {}, globals: { [global]: settings } })
					.globals[0];

			expect(flags("site-settings", {})).toMatchObject(published);
			expect(flags("site-settings", { publish: false })).toMatchObject(drafted);
			expect(flags("banner", {})).toMatchObject(live);
			expect(flags("banner", { write: false })).toMatchObject(off);
		});
	});

	describe("startup errors", () => {
		it("refuses false as an entity value and says to remove the entry", () => {
			expect(() =>
				normalize({ collections: { pages: false as never } }),
			).toThrow(/"pages" is set to false. Remove the entry/);
			expect(() =>
				normalize({ collections: {}, globals: { banner: false as never } }),
			).toThrow(/Global "banner" is set to false. Remove the entry/);
		});

		it.each([["no"], [0], [[]], [null], [1]])(
			"refuses %j as an entity value",
			(value) => {
				expect(() =>
					normalize({ collections: { pages: value as never } }),
				).toThrow(/"pages" has .*Use true or an object of/);
			},
		);

		it("skips an entity whose value is undefined", () => {
			expect(
				normalize({ collections: { pages: undefined } }).collections,
			).toEqual([]);
		});

		it("refuses an unknown option and names the allowed ones", () => {
			const typo: Record<string, unknown> = { wirte: false };
			const unknown: Record<string, unknown> = { nope: true };

			expect(() => normalize({ collections: { pages: typo } })).toThrow(
				/unknown option "wirte".*read, write, publish/,
			);
			expect(() =>
				normalize({ collections: {}, globals: { banner: unknown } }),
			).toThrow(/Global "banner" has the unknown option "nope"/);
		});

		it("refuses delete on a global", () => {
			const deletable: Record<string, unknown> = { delete: true };

			expect(() =>
				normalize({ collections: {}, globals: { banner: deletable } }),
			).toThrow(/unknown option "delete".*read, write, publish\./);
		});

		it("refuses the removed unattended delete", () => {
			const bins: CollectionConfig = { slug: "bins", trash: true, fields: [] };
			const unattended: Record<string, unknown> = { delete: "unattended" };

			expect(() =>
				normalize(
					{ collections: { bins: unattended } },
					rawConfig([users, bins]),
				),
			).toThrow(/delete: "unattended", which was removed in 3\.0/);
		});

		it.each([
			["userCollection", "users", /admin user collection/],
			["apiKeys", { slug: "keys" }, /legacyApiKeys\.slug/],
			["auth", { resolve: () => null }, /withMcpxAuth/],
		])(
			"refuses the removed %s option and names the replacement",
			(name, value, hint) => {
				const raw: unknown = { collections: {}, [name]: value };
				const options = raw as McpxPluginOptions;

				expect(() => normalize(options)).toThrow(hint);
				expect(() => normalize(options)).toThrow(/upgrading-to-30/);
			},
		);

		it("refuses an option that is not a boolean", () => {
			for (const name of ["read", "write", "publish"]) {
				const settings: Record<string, unknown> = { [name]: "yes" };

				expect(() =>
					normalize({
						collections: { pages: settings },
					}),
				).toThrow(new RegExp(`has ${name}: "yes". Use true or false`));
			}

			expect(() =>
				normalize({
					collections: {},
					globals: { banner: { read: 1 as unknown as boolean } },
				}),
			).toThrow(/Use true or false/);
		});

		it("names the replacement for the old write modes", () => {
			expect(() =>
				normalize({
					collections: { pages: { write: "draft" as unknown as boolean } },
				}),
			).toThrow(/write: "draft".*Use \{ publish: false \}/);
			expect(() =>
				normalize({
					collections: { pages: { write: "live" as unknown as boolean } },
				}),
			).toThrow(/write: "live".*on by default/);
		});

		it("refuses publish: true on an entity without drafts", () => {
			expect(() =>
				normalize({ collections: { tags: { publish: true } } }),
			).toThrow(/"tags" has no drafts.*publish: true/);
			expect(() =>
				normalize({ collections: {}, globals: { banner: { publish: true } } }),
			).toThrow(/"banner" has no drafts/);
		});

		it("refuses publish: false on an entity without drafts and names the fix", () => {
			expect(() =>
				normalize({ collections: { tags: { publish: false } } }),
			).toThrow(/"tags" has no drafts, so every write goes live.*write: false/);
			expect(() =>
				normalize({ collections: {}, globals: { banner: { publish: false } } }),
			).toThrow(/"banner" has no drafts/);
		});

		it("refuses publish: true with write: false", () => {
			expect(() =>
				normalize({ collections: { pages: { write: false, publish: true } } }),
			).toThrow(/publish: true but write: false/);
		});

		it("refuses versions as an unknown option", () => {
			const settings: Record<string, unknown> = { versions: true };

			expect(() => normalize({ collections: { pages: settings } })).toThrow(
				/unknown option "versions"/,
			);
		});

		it("refuses a write on a collection with an experimental localized status and names the fix", () => {
			// Payload 4 has neither option and localizes the status on its own.
			const localized = {
				...pages,
				versions: { drafts: { localizeStatus: true } },
			} as unknown as CollectionConfig;
			const config = {
				...rawConfig([users, localized]),
				experimental: { localizeStatus: true },
			} as unknown as Config;

			expect(() =>
				normalize(
					{ collections: { pages: true } },
					rawConfig([users, localized]),
				),
			).not.toThrow();
			expect(() => normalize({ collections: { pages: true } }, config)).toThrow(
				/localizeStatus.*Set publish: false or write: false\./,
			);
			expect(
				normalize({ collections: { pages: { publish: false } } }, config)
					.collections[0],
			).toMatchObject({ write: true, publish: false });
			expect(
				normalize({ collections: { pages: { write: false } } }, config)
					.collections[0]?.write,
			).toBe(false);
		});
	});

	it("refuses write on auth and internal collections", () => {
		const config = rawConfig([users, pages]);

		expect(() =>
			normalize({ collections: { users: { write: true } } }, config),
		).toThrow(/Auth collection/);
		// Read is refused too: auth documents carry credentials.
		expect(() => normalize({ collections: { users: true } }, config)).toThrow(
			/Auth collection/,
		);
		expect(() =>
			normalize(
				{
					collections: { pages: { write: true } },
					legacyApiKeys: { slug: "pages" },
				},
				config,
			),
		).toThrow(/"pages" is reserved for mcpx/);
		expect(() =>
			normalize(
				{ collections: {} },
				rawConfig([users, { slug: "mcpx-connections", fields: [] }]),
			),
		).toThrow(/"mcpx-connections" is reserved for mcpx/);
	});

	it("refuses write on a collection without timestamps", () => {
		const config = rawConfig([users, { ...pages, timestamps: false }]);

		expect(() => normalize({ collections: { pages: true } }, config)).toThrow(
			/timestamps/,
		);
	});

	it("accepts a collection with timestamps undefined", () => {
		const config = rawConfig([
			users,
			{ ...pages, timestamps: undefined } as unknown as CollectionConfig,
		]);

		expect(() =>
			normalize({ collections: { pages: true } }, config),
		).not.toThrow();
	});

	it("refuses Payload's internal collections and names them", () => {
		expect(() =>
			normalize({ collections: { "payload-preferences": true } }),
		).toThrow(/"payload-preferences" is internal to Payload/);

		// A config collection with the prefix is refused as well.
		const config = rawConfig([users, { slug: "payload-custom", fields: [] }]);

		expect(() =>
			normalize({ collections: { "payload-custom": true } }, config),
		).toThrow(/"payload-custom" cannot be exposed/);
	});

	describe("folder collection", () => {
		// Payload 4 has no root `folders` option.
		const withFolders = (folders: unknown): Config =>
			({ ...rawConfig(), folders }) as unknown as Config;
		const sanitized = (
			collections: Record<string, unknown>[],
			globals: Record<string, unknown>[] = [],
		) => ({ collections, globals }) as unknown as SanitizedConfig;

		it("exposes Payload's folder collection with the ordinary defaults", () => {
			expect(
				normalize({ collections: { "payload-folders": true } }).collections[0],
			).toEqual({
				slug: "payload-folders",
				read: true,
				write: true,
				publish: false,
				liveWrite: true,
				hasDrafts: false,
				hasVersions: false,
				delete: false,
				isUpload: false,
				fieldName: "payloadFolders",
			});
		});

		it("follows the folder slug of the config", () => {
			const config = withFolders({ slug: "dirs" });

			expect(
				normalize({ collections: { dirs: { write: false } } }, config)
					.collections[0],
			).toMatchObject({ slug: "dirs", read: true, write: false });
			expect(() =>
				normalize({ collections: { "payload-folders": true } }, config),
			).toThrow(/"payload-folders" is internal to Payload/);
		});

		it("refuses the folder collection where folders are off", () => {
			expect(() =>
				normalize(
					{ collections: { "payload-folders": true } },
					withFolders(false),
				),
			).toThrow(/"payload-folders" is internal to Payload/);
		});

		it("refuses delete on the folder collection", () => {
			expect(() =>
				normalize({ collections: { "payload-folders": { delete: true } } }),
			).toThrow(/"payload-folders" holds folders.*Remove delete\./);
		});

		it("refuses the removed folders option and names the upgrade section", () => {
			const options = {
				collections: { pages: true },
				folders: false,
			} as unknown as McpxPluginOptions;

			expect(() => normalize(options)).toThrow(
				/folders option was removed in 3\.0.*#upgrading-to-30/,
			);
		});

		it("refuses a folder collection missing from the sanitized config", () => {
			const normalized = normalize({
				collections: { "payload-folders": true },
			});

			expect(() => {
				reconcileOptions(rawConfig(), sanitized([]), normalized);
			}).toThrow(/Folder collection "payload-folders" does not exist/);
		});

		it("refuses a folder collection that overrides gave versions", () => {
			const normalized = normalize({
				collections: { "payload-folders": true },
			});
			const folders = (versions: unknown) =>
				sanitized([{ slug: "payload-folders", versions }]);

			expect(() => {
				reconcileOptions(rawConfig(), folders(false), normalized);
			}).not.toThrow();
			expect(() => {
				reconcileOptions(rawConfig(), folders({ drafts: false }), normalized);
			}).toThrow(/auth, trash, upload or versions/);
		});

		it("refuses delete on a hierarchy collection", () => {
			const config = rawConfig([users, { slug: "dirs", fields: [] }]);
			const normalized = normalize(
				{ collections: { dirs: { delete: true } } },
				config,
			);

			expect(() => {
				reconcileOptions(
					config,
					sanitized([{ slug: "dirs", hierarchy: false }]),
					normalized,
				);
			}).not.toThrow();
			expect(() => {
				reconcileOptions(
					config,
					sanitized([{ slug: "dirs", hierarchy: {} }]),
					normalized,
				);
			}).toThrow(/"dirs" is a folder or tag collection.*Remove delete\./);
		});
	});

	it("takes versions from the sanitized config, keeping the entities", () => {
		const normalized = normalize({
			collections: { tags: true },
			globals: { banner: true },
		});
		const [tagsEntity] = normalized.collections;
		const sanitized = {
			collections: [{ slug: "tags", versions: { drafts: false } }],
			globals: [{ slug: "banner", versions: { drafts: false } }],
		} as unknown as SanitizedConfig;

		reconcileOptions(rawConfig(), sanitized, normalized);

		expect(normalized.collections[0]).toBe(tagsEntity);
		expect(tagsEntity?.hasVersions).toBe(true);
		expect(normalized.globals[0]?.hasVersions).toBe(true);
	});

	it("leaves globals empty when the option is omitted", () => {
		expect(normalize({ collections: { pages: true } }).globals).toEqual([]);
	});

	it("refuses an unknown global", () => {
		expect(() =>
			normalize({ collections: {}, globals: { nope: true } }),
		).toThrow(/Exposed global "nope" does not exist/);
	});

	it("lets a global and a collection share a capability field name", () => {
		const settings: GlobalConfig = { slug: "settings", fields: [] };
		const collection: CollectionConfig = { slug: "settings", fields: [] };
		const config = rawConfig([users, collection], [settings]);

		// Separate capability groups, so the two never collide.
		const normalized = normalize(
			{ collections: { settings: true }, globals: { settings: true } },
			config,
		);

		expect(normalized.collections[0]?.fieldName).toBe("settings");
		expect(normalized.globals[0]?.fieldName).toBe("settings");
	});

	it("refuses two globals mapping to the same capability field name", () => {
		const config = rawConfig(
			[users],
			[
				{ slug: "site-settings", fields: [] },
				{ slug: "site_settings", fields: [] },
			],
		);

		expect(() =>
			normalize(
				{
					collections: {},
					globals: { "site-settings": true, site_settings: true },
				},
				config,
			),
		).toThrow(/another exposed global already uses/);
	});

	it("requires admin.user to be an existing auth collection", () => {
		const withAdminUser = (user: string): Config => ({
			...rawConfig(),
			admin: { user },
		});

		expect(() => normalize({ collections: {} }, withAdminUser("nope"))).toThrow(
			/does not exist/,
		);
		expect(() => normalize({ collections: {} }, withAdminUser("tags"))).toThrow(
			/not an auth collection/,
		);
	});

	it("acts as the first auth collection without admin.user", () => {
		const members: CollectionConfig = {
			slug: "members",
			auth: true,
			fields: [],
		};

		expect(
			normalize({ collections: {} }, rawConfig([pages, members, users]))
				.userCollection,
		).toBe("members");
	});

	it("refuses a config without any auth collection", () => {
		expect(() => normalize({ collections: {} }, rawConfig([pages]))).toThrow(
			"mcpx needs an auth collection; add one or set admin.user",
		);
	});

	it("validates custom tool names", () => {
		const tool = (name: string) => ({
			name,
			description: "",
			handler: () => ({ content: [] }),
		});

		expect(() =>
			normalize({ collections: {}, tools: [tool("bad-name")] }),
		).toThrow(/must match/);
		expect(() =>
			normalize({ collections: {}, tools: [tool("patchDocument")] }),
		).toThrow(/reserved/);
		expect(() =>
			normalize({ collections: {}, tools: [tool("echo"), tool("echo")] }),
		).toThrow(/used twice/);
	});

	it("refuses capability field name collisions", () => {
		const config = rawConfig([users, pages, { ...pages, slug: "Pages" }]);

		expect(() =>
			normalize({ collections: { pages: true, Pages: true } }, config),
		).toThrow(/capability field/);
	});

	describe("oauth", () => {
		const withServer = (overrides: Partial<Config> = {}): Config => ({
			...rawConfig(),
			serverURL: "https://cms.example.com",
			...overrides,
		});

		it("is on by default with serverURL and the database KV, and off with false", () => {
			const on = normalize({ collections: {} }, withServer());
			const off = normalize({ collections: {}, oauth: false }, withServer());

			expect([on.oauth, on.oauthOff]).toEqual([{}, undefined]);
			expect([off.oauth, off.oauthOff]).toEqual([undefined, undefined]);
		});

		it("leaves the default off with a reason without a usable serverURL", () => {
			expect(normalize({ collections: {} })).toMatchObject({
				oauth: undefined,
				oauthOff: expect.stringMatching(/oauth needs serverURL/),
			});
			expect(
				normalize(
					{ collections: {} },
					withServer({ serverURL: "https://cms.example.com/" }),
				),
			).toMatchObject({
				oauth: undefined,
				oauthOff: expect.stringMatching(/origin without a path/),
			});
		});

		it("leaves the default off with a reason where config.kv replaces the database KV", () => {
			expect(
				normalize(
					{ collections: {} },
					withServer({ kv: {} as unknown as NonNullable<Config["kv"]> }),
				),
			).toMatchObject({
				oauth: undefined,
				oauthOff: expect.stringMatching(/database KV adapter/),
			});
		});

		it("refuses an explicit oauth without serverURL", () => {
			expect(() => normalize({ collections: {}, oauth: {} })).toThrow(
				/oauth needs serverURL/,
			);
		});
	});

	describe("presets", () => {
		const preset = {
			label: "Tags only",
			capabilities: { collections: { tags: { read: true } } },
		};

		it("keeps the app presets", () => {
			expect(
				normalize({ collections: {}, presets: { "tags-only": preset } })
					.presets,
			).toEqual({ "tags-only": preset });
		});

		it.each([["Tags"], ["1tags"], ["tags_only"], [""]])(
			"refuses the preset name %j",
			(name) => {
				expect(() =>
					normalize({ collections: {}, presets: { [name]: preset } }),
				).toThrow(/must match/);
			},
		);

		it.each([["read"], ["write"], ["everything"]])(
			"refuses the built-in name %s",
			(name) => {
				expect(() =>
					normalize({ collections: {}, presets: { [name]: preset } }),
				).toThrow(/reserved for a built-in preset/);
			},
		);

		it("refuses a preset without a label or capabilities", () => {
			const broken = { label: "" } as unknown as typeof preset;

			expect(() => normalize({ collections: {}, presets: { broken } })).toThrow(
				/needs a label and a capabilities object/,
			);
		});
	});

	describe("default exposure", () => {
		const hidden: CollectionConfig = {
			slug: "hidden-things",
			admin: { hidden: () => true },
			fields: [],
		};
		const internal: CollectionConfig = { slug: "payload-custom", fields: [] };
		const untimed: CollectionConfig = {
			slug: "untimed",
			timestamps: false,
			fields: [],
		};
		const config = rawConfig([users, pages, tags, hidden, internal, untimed]);

		it("exposes every collection that is not auth, hidden or internal, and every global", () => {
			const normalized = normalize({}, config);

			expect(normalized.exposeAll).toBe(true);
			expect(normalized.collections.map(({ slug }) => slug)).toEqual([
				"pages",
				"tags",
				"untimed",
			]);
			expect(normalized.globals.map(({ slug }) => slug)).toEqual([
				"site-settings",
				"banner",
			]);
			expect(
				normalized.collections.find(({ slug }) => slug === "pages"),
			).toMatchObject({
				read: true,
				write: true,
				publish: true,
				delete: false,
			});
		});

		it("exposes a collection without timestamps read-only with a note, where an explicit entry throws", () => {
			const normalized = normalize({}, config);

			expect(
				normalized.collections.find(({ slug }) => slug === "untimed"),
			).toMatchObject({ read: true, write: false });
			expect(normalized.exposureNotes).toEqual([
				expect.stringMatching(/"untimed" has timestamps disabled/),
			]);
			expect(() =>
				normalize({ collections: { untimed: true } }, config),
			).toThrow(/timestamps/);
		});

		it("keeps a set collections option exact, and exposes no global by default then", () => {
			const normalized = normalize({ collections: { tags: true } }, config);

			expect(normalized.collections.map(({ slug }) => slug)).toEqual(["tags"]);
			expect(normalized.globals).toEqual([]);
			expect(normalized.exposureNotes).toEqual([]);
		});

		it("keeps a set globals option exact", () => {
			expect(
				normalize({ globals: { banner: true } }, config).globals.map(
					({ slug }) => slug,
				),
			).toEqual(["banner"]);
		});

		it("names collections added after mcpx ran", () => {
			const normalized = normalize({}, config);
			const late = reconcileOptions(
				config,
				{
					collections: [
						...normalized.collections.map(({ slug }) => ({ slug })),
						{ slug: "late-posts" },
						{ slug: "mcpx-connections" },
						{ slug: "payload-preferences" },
					],
					globals: [],
				} as unknown as SanitizedConfig,
				normalized,
			);

			expect(late).toEqual([
				expect.stringMatching(/"late-posts" was added after mcpx ran/),
			]);
		});
	});

	it("validates limits", () => {
		expect(() =>
			normalize({ collections: {}, limits: { maxLimit: 0 } }),
		).toThrow(/limits/);
		expect(() =>
			normalize({ collections: {}, limits: { maxDepth: -1 } }),
		).toThrow(/limits/);
		expect(
			normalize({ collections: {}, limits: { maxDepth: 0 } }).limits.maxDepth,
		).toBe(0);
	});
});
