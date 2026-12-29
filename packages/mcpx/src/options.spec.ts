import { sqliteAdapter } from "@payloadcms/db-sqlite";
import { describe, expect, it } from "vitest";

import { normalizeOptions, reconcileOptions } from "./options.js";
import { BUILTIN_TOOLS } from "./tools/builtin.js";
import {
	pages,
	posts,
	snippets,
	tags,
	users,
} from "../test/fixtures/collections.js";
import { banner, siteSettings } from "../test/fixtures/globals.js";

import type { McpxAnyTool, McpxPluginOptions, McpxSharp } from "./types.js";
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

describe("normalizeOptions", () => {
	it("applies defaults", () => {
		const normalized = normalize({ collections: { pages: true } });

		expect(normalized).toMatchObject({
			endpointPath: "/mcpx",
			limits: { maxLimit: 25, maxDepth: 1 },
			userCollection: "users",
			scopes: {},
			tools: [],
			exposeAll: false,
		});
		expect(normalized.serverInfo.name).toBe("payloadcms-mcpx");
		expect(normalized.diagnostics).toBe(true);
	});

	it("refuses a sharp that is not a function", () => {
		expect(() =>
			normalize({
				collections: { pages: true },
				sharp: "sharp" as unknown as McpxSharp,
			}),
		).toThrow("sharp is not a function");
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
					access: {
						read: true,
						create: true,
						update: true,
						publish: true,
						delete: false,
					},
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
					access: {
						read: true,
						create: true,
						update: true,
						publish: true,
						delete: false,
					},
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
					{ collections: { snippets: { access: { read: false } } } },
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
					access: {
						read: true,
						create: true,
						update: true,
						publish: true,
						delete: false,
					},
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
					access: {
						read: true,
						create: false,
						update: true,
						publish: true,
						delete: false,
					},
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
					access: {
						read: true,
						create: false,
						update: true,
						publish: true,
						delete: false,
					},
				},
			]);
		});
	});

	describe("the options", () => {
		it("takes read: false away, with the writes that need it", () => {
			expect(
				normalize({ collections: { pages: { access: { read: false } } } })
					.collections[0],
			).toMatchObject({
				read: false,
				write: false,
				access: { read: false, create: false, update: false },
			});
		});

		it("takes update: false away, with create", () => {
			expect(
				normalize({ collections: { pages: { access: { update: false } } } })
					.collections[0],
			).toMatchObject({ write: false, access: { create: false } });
		});

		it("keeps a create declared next to update: false", () => {
			expect(
				normalize({
					collections: { tags: { access: { create: true, update: false } } },
				}).collections[0],
			).toMatchObject({
				write: false,
				liveWrite: true,
				access: { create: true },
			});
		});

		it("keeps an access function and counts it as allowed", () => {
			const update = () => ({ title: { equals: "a" } });
			const entry = normalize({
				collections: { pages: { access: { update } } },
			}).collections[0];

			expect(entry).toMatchObject({ write: true, publish: true });
			expect(entry?.access.update).toBe(update);
		});

		it("takes publish: false away", () => {
			expect(
				normalize({ collections: { pages: { access: { publish: false } } } })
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
				collections: { pages: true, tags: { access: { delete: true } } },
			});

			expect(normalized.collections.map((entry) => entry.delete)).toEqual([
				false,
				true,
			]);
		});

		it("keeps drafts apart from the version history", () => {
			expect(
				normalize({ collections: { pages: { access: { publish: false } } } })
					.collections[0],
			).toMatchObject({ hasDrafts: true, hasVersions: true });
		});

		it("ignores publish when update is off", () => {
			expect(
				normalize({
					collections: { pages: { access: { update: false, publish: false } } },
				}).collections[0],
			).toMatchObject({ write: false, publish: false });
		});

		it.each([
			["create", { create: true }],
			["update", { update: () => true }],
			["delete", { delete: true }],
		])("refuses read: false with %s", (_name, extra) => {
			expect(() =>
				normalize({
					collections: { pages: { access: { read: false, ...extra } } },
				}),
			).toThrow(/access.read: false but create, update or delete on/);
		});
	});

	describe("the write flags", () => {
		const off = { write: false, publish: false, liveWrite: false };
		const drafted = { write: true, publish: false, liveWrite: false };
		const published = { write: true, publish: true, liveWrite: false };
		const live = { write: true, publish: false, liveWrite: true };

		it.each([
			["tags", { access: { update: false } }, off],
			["pages", { access: { update: false } }, off],
			["pages", {}, published],
			["pages", { access: { publish: false } }, drafted],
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
			expect(
				flags("site-settings", { access: { publish: false } }),
			).toMatchObject(drafted);
			expect(flags("banner", {})).toMatchObject(live);
			expect(flags("banner", { access: { update: false } })).toMatchObject(off);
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
				).toThrow(/"pages" has .*Use true or \{ access/);
			},
		);

		it("skips an entity whose value is undefined", () => {
			expect(
				normalize({ collections: { pages: undefined } }).collections,
			).toEqual([]);
		});

		it("refuses an unknown option", () => {
			const typo: Record<string, unknown> = { acess: {} };
			const unknown: Record<string, unknown> = { nope: true };

			expect(() => normalize({ collections: { pages: typo } })).toThrow(
				/unknown option "acess". The options are access and mimeTypes/,
			);
			expect(() =>
				normalize({ collections: {}, globals: { banner: unknown } }),
			).toThrow(
				/Global "banner" has the unknown option "nope". The only option is access/,
			);
		});

		describe("mimeTypes", () => {
			const receipts: CollectionConfig = {
				slug: "receipts",
				upload: true,
				fields: [],
			};
			const withTypes = (slug: string, mimeTypes: unknown) =>
				normalize(
					{ collections: { [slug]: { mimeTypes: mimeTypes as string[] } } },
					rawConfig([users, pages, receipts]),
				);

			it("keeps the types of an upload collection", () => {
				expect(
					withTypes("receipts", ["application/pdf"]).collections[0],
				).toMatchObject({ isUpload: true, mimeTypes: ["application/pdf"] });
			});

			it("refuses them on another collection", () => {
				expect(() => withTypes("pages", ["application/pdf"])).toThrow(
					/"pages" has mimeTypes but is not an upload collection/,
				);
			});

			it.each([[[]], ["application/pdf"], [["pdf"]], [[1]]])(
				"refuses %j",
				(mimeTypes) => {
					expect(() => withTypes("receipts", mimeTypes)).toThrow(
						/"receipts" has mimeTypes: .*Use a list/,
					);
				},
			);
		});

		it.each(["read", "write", "publish", "delete"])(
			"refuses the removed %s flag with the access that replaces it",
			(name) => {
				const settings: Record<string, unknown> = { [name]: false };

				expect(() => normalize({ collections: { pages: settings } })).toThrow(
					`Collection "pages" has the option "${name}", which was removed. Use access: { update: false } instead of write: false, access: { publish: false } instead of publish: false, access: { delete: true } instead of delete: true.`,
				);
			},
		);

		it("refuses an unknown access and names the operations", () => {
			const typo: Record<string, unknown> = { access: { updat: false } };
			const deletable: Record<string, unknown> = { access: { delete: true } };

			expect(() => normalize({ collections: { pages: typo } })).toThrow(
				/unknown access "updat".*read, create, update, publish, delete/,
			);
			expect(() =>
				normalize({ collections: {}, globals: { banner: deletable } }),
			).toThrow(/unknown access "delete".*read, update, publish\./);
		});

		it.each([
			["userCollection", "users", /admin user collection/],
			["apiKeys", { slug: "keys" }, /Payload API keys/],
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

		it("refuses access that is neither a boolean nor a function", () => {
			const settings: Record<string, unknown> = { access: { read: "yes" } };
			const notObject: Record<string, unknown> = { access: true };

			expect(() => normalize({ collections: { pages: settings } })).toThrow(
				/has access.read: "yes". Use a boolean or an access function/,
			);
			expect(() => normalize({ collections: { pages: notObject } })).toThrow(
				/has access that is not an object/,
			);
		});

		it.each([true, false, () => true])(
			"refuses access.publish %s on an entity without drafts",
			(publish) => {
				expect(() =>
					normalize({ collections: { tags: { access: { publish } } } }),
				).toThrow(
					'Collection "tags" has access.publish but no drafts, so there is nothing to publish.',
				);
				expect(() =>
					normalize({
						collections: {},
						globals: { banner: { access: { publish } } },
					}),
				).toThrow(/Global "banner" has access.publish but no drafts/);
			},
		);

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
				/localizeStatus.*Set access: \{ publish: false \} or access: \{ update: false \}\./,
			);
			expect(
				normalize(
					{ collections: { pages: { access: { publish: false } } } },
					config,
				).collections[0],
			).toMatchObject({ write: true, publish: false });
			expect(
				normalize(
					{ collections: { pages: { access: { update: false } } } },
					config,
				).collections[0]?.write,
			).toBe(false);
		});
	});

	it("refuses write on auth and internal collections", () => {
		const config = rawConfig([users, pages]);

		expect(() =>
			normalize(
				{ collections: { users: { access: { update: true } } } },
				config,
			),
		).toThrow(/Auth collection/);
		// Read is refused too: auth documents carry credentials.
		expect(() => normalize({ collections: { users: true } }, config)).toThrow(
			/Auth collection/,
		);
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
				access: {
					read: true,
					create: true,
					update: true,
					publish: true,
					delete: false,
				},
			});
		});

		it("follows the folder slug of the config", () => {
			const config = withFolders({ slug: "dirs" });

			expect(
				normalize(
					{ collections: { dirs: { access: { update: false } } } },
					config,
				).collections[0],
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
				normalize({
					collections: { "payload-folders": { access: { delete: true } } },
				}),
			).toThrow(/"payload-folders" holds folders.*Remove access.delete\./);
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
				{ collections: { dirs: { access: { delete: true } } } },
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
			}).toThrow(
				/"dirs" is a folder or tag collection.*Remove access.delete\./,
			);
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
			access: () => true,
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

	it.each([
		[
			"neither access nor a collection",
			{},
			'Tool "x" needs access, or collection and requires. Standalone tools must declare access, e.g. access: ({ req }) => hasScope(req, "reports").',
		],
		[
			"a collection without requires",
			{ collection: "pages" },
			'Tool "x" needs access, or collection and requires.',
		],
		[
			"access and a collection",
			{ access: () => true, collection: "pages", requires: "read" },
			'Tool "x" declares access and collection. Use one of them.',
		],
		[
			"isEnabled",
			{ isEnabled: () => true },
			'Tool "x" has isEnabled, which was removed. Use access: ({ req }) => ..., or collection and requires.',
		],
		[
			"an unknown requires",
			{ collection: "pages", requires: "write" },
			'Tool "x" has requires: "write". Use "read", "create", "update" or "delete".',
		],
		[
			"an unexposed collection",
			{ collection: "posts", requires: "read" },
			'Tool "x" is bound to "posts", which mcpx does not expose.',
		],
	])("refuses a tool with %s", (_, declared, message) => {
		const tool = {
			name: "x",
			description: "",
			handler: () => ({ content: [] }),
			...declared,
		} as unknown as McpxAnyTool;

		expect(() =>
			normalize({ collections: { pages: true }, tools: [tool] }),
		).toThrow(message);
	});

	it("accepts a standalone and a bound tool", () => {
		const tool = (declared: object) =>
			({
				name: "collection" in declared ? "bound" : "standalone",
				description: "",
				handler: () => ({ content: [] }),
				...declared,
			}) as unknown as McpxAnyTool;

		expect(
			normalize({
				collections: { pages: true },
				tools: [
					tool({ access: () => true }),
					tool({ collection: "pages", requires: "update" }),
				],
			}).tools,
		).toHaveLength(2);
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

	describe("scopes", () => {
		it("keeps the app scopes", () => {
			expect(
				normalize({
					collections: {},
					scopes: { reports: { label: "Run site reports" } },
				}).scopes,
			).toEqual({ reports: { label: "Run site reports" } });
		});

		it.each([["Reports"], ["1reports"], ["site_reports"], [""]])(
			"refuses the scope name %j",
			(name) => {
				expect(() =>
					normalize({ collections: {}, scopes: { [name]: { label: "X" } } }),
				).toThrow(
					`[payloadcms-mcpx] Scope name "${name}" must match ^[a-z][a-z0-9-]*$.`,
				);
			},
		);

		it.each([["read"], ["write"], ["publish"], ["delete"]])(
			"refuses the built-in name %s",
			(name) => {
				expect(() =>
					normalize({ collections: {}, scopes: { [name]: { label: "X" } } }),
				).toThrow(
					`[payloadcms-mcpx] Scope "${name}" is built in and cannot be declared.`,
				);
			},
		);

		it("refuses a scope without a label", () => {
			expect(() =>
				normalize({ collections: {}, scopes: { reports: { label: "" } } }),
			).toThrow(/Scope "reports" needs a label/);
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
