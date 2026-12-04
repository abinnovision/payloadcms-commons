import { describe, expect, it } from "vitest";

import {
	narrowToPermissions,
	presetCapabilities,
	resolveCapabilities,
	scopeSlugs,
	storedCapabilities,
} from "./capabilities.js";
import { entity } from "../test/builders/scope.js";

import type { NormalizedOptions } from "./options.js";

const options = {
	collections: [
		{
			slug: "pages",
			read: true,
			write: true,
			publish: true,
			hasDrafts: true,
			fieldName: "pages",
		},
		{
			slug: "my-tags",
			read: true,
			write: false,
			publish: false,
			hasDrafts: false,
			fieldName: "myTags",
		},
	],
	globals: [
		{
			slug: "site-settings",
			read: true,
			write: true,
			publish: false,
			hasDrafts: true,
			fieldName: "siteSettings",
		},
		{
			slug: "banner",
			read: true,
			write: false,
			publish: false,
			hasDrafts: false,
			fieldName: "banner",
		},
	],
	tools: [{ name: "echo" }, { name: "other" }],
} as unknown as NormalizedOptions;

describe("resolveCapabilities", () => {
	it("ands the plugin config with the key checkboxes for globals", () => {
		const resolved = resolveCapabilities(options, {
			globals: {
				siteSettings: { read: true, write: true },
				banner: { read: true, write: true },
			},
		});

		expect(resolved.globals).toEqual({
			"site-settings": { read: true, write: true, publish: false },
			banner: { read: true, write: false, publish: false },
		});
		expect(scopeSlugs(resolved.globals).readable).toEqual([
			"site-settings",
			"banner",
		]);
		expect(scopeSlugs(resolved.globals).writable).toEqual(["site-settings"]);
	});

	it("closes every global on a key issued before globals existed", () => {
		/* Such a key document has no `globals` group at all. */
		const resolved = resolveCapabilities(options, {
			collections: { pages: { read: true, write: true } },
		});

		expect(resolved.globals).toEqual({
			"site-settings": { read: false, write: false, publish: false },
			banner: { read: false, write: false, publish: false },
		});
		expect(scopeSlugs(resolved.globals).readable).toEqual([]);
		expect(scopeSlugs(resolved.globals).writable).toEqual([]);
	});

	it("ands the plugin config with the key checkboxes", () => {
		const resolved = resolveCapabilities(options, {
			collections: {
				pages: { read: true, write: true },
				myTags: { read: true, write: true },
			},
			tools: { echo: true },
		});

		expect(resolved.collections).toEqual({
			pages: { read: true, write: true, publish: false },
			"my-tags": { read: true, write: false, publish: false },
		});
		expect(resolved.tools).toEqual({ echo: true, other: false });
		expect(scopeSlugs(resolved.collections).readable).toEqual([
			"pages",
			"my-tags",
		]);
		expect(scopeSlugs(resolved.collections).writable).toEqual(["pages"]);
	});

	it("treats a missing checkbox as refused", () => {
		const resolved = resolveCapabilities(options, {
			collections: { pages: { read: true } },
		});

		expect(resolved.collections["pages"]).toEqual({
			read: true,
			write: false,
			publish: false,
		});
		expect(resolved.collections["my-tags"]).toEqual({
			read: false,
			write: false,
			publish: false,
		});
		expect(resolved.tools).toEqual({ echo: false, other: false });
	});

	it("grants publish only where the config allows it and the box is ticked", () => {
		const ticked = resolveCapabilities(options, {
			collections: { pages: { read: true, write: true, publish: true } },
			globals: { siteSettings: { read: true, write: true, publish: true } },
		});

		expect(scopeSlugs(ticked.collections).publishable).toEqual(["pages"]);
		// site-settings keeps writes as drafts, so the config never offers publish.
		expect(scopeSlugs(ticked.globals).publishable).toEqual([]);
	});

	it("refuses publish to a key that may not write", () => {
		const resolved = resolveCapabilities(options, {
			collections: { pages: { read: true, publish: true } },
		});

		expect(scopeSlugs(resolved.collections).publishable).toEqual([]);
	});

	it("refuses write and publish to a key that may not read", () => {
		const resolved = resolveCapabilities(options, {
			collections: { pages: { write: true, publish: true } },
		});

		expect(resolved.collections["pages"]).toMatchObject({
			read: false,
			write: false,
			publish: false,
		});
	});

	it("closes publish on a key issued before the checkbox existed", () => {
		const resolved = resolveCapabilities(options, {
			collections: { pages: { read: true, write: true } },
		});

		expect(resolved.collections["pages"]).toMatchObject({ publish: false });
		expect(scopeSlugs(resolved.collections).publishable).toEqual([]);
	});

	it("grants delete only where the config exposes it and read and delete are ticked", () => {
		const withDelete = {
			collections: [
				entity("pages", { delete: true }),
				entity("posts", { delete: true }),
				entity("tags", { delete: true }),
				entity("notes"),
			],
			globals: [],
			tools: [],
		} as unknown as NormalizedOptions;
		const resolved = resolveCapabilities(withDelete, {
			collections: {
				pages: { read: true, delete: true },
				posts: { read: true },
				tags: { delete: true },
				notes: { read: true, delete: true },
			},
		});

		expect(scopeSlugs(resolved.collections).deletable).toEqual(["pages"]);
	});

	it("survives keys without any capabilities", () => {
		expect(
			scopeSlugs(resolveCapabilities(options, undefined).collections).readable,
		).toEqual([]);
		expect(
			scopeSlugs(resolveCapabilities(options, "garbage").collections).readable,
		).toEqual([]);
	});

	it("ignores slugs the config does not expose", () => {
		const resolved = resolveCapabilities(options, {
			collections: { users: { read: true, write: true } },
		});

		expect(resolved.collections).not.toHaveProperty("users");
	});
});

describe("storedCapabilities", () => {
	const withDelete = {
		collections: [
			entity("pages", { delete: true }),
			entity("my-tags", { fieldName: "myTags" }),
		],
		globals: [entity("banner")],
		tools: [{ name: "echo" }],
	} as unknown as NormalizedOptions;

	it("turns slug-keyed grants into the capabilities they resolve to", () => {
		const resolved = resolveCapabilities(
			withDelete,
			storedCapabilities(withDelete, {
				collections: {
					pages: { read: true, delete: true },
					"my-tags": { read: true, write: true },
				},
				globals: { banner: { read: true } },
				tools: { echo: true },
			}),
		);

		expect(resolved.collections["pages"]).toEqual({
			read: true,
			write: false,
			publish: false,
			delete: true,
		});
		expect(resolved.collections["my-tags"]?.write).toBe(true);
		expect(resolved.globals["banner"]?.read).toBe(true);
		expect(resolved.tools).toEqual({ echo: true });
	});
});

describe("presetCapabilities", () => {
	const exposed = {
		collections: [
			entity("pages", { publish: true, delete: true }),
			entity("my-tags", { fieldName: "myTags", write: false }),
		],
		globals: [entity("banner", { publish: true })],
		tools: [{ name: "echo" }],
		presets: {
			"pages-only": {
				label: "Pages only",
				capabilities: { collections: { pages: { read: true, write: true } } },
			},
		},
	} as unknown as NormalizedOptions;

	const resolve = (name: string) =>
		resolveCapabilities(exposed, presetCapabilities(exposed, name));

	const only = (granted: string[]) => ({
		read: granted.includes("read"),
		write: granted.includes("write"),
		publish: granted.includes("publish"),
		delete: granted.includes("delete"),
	});

	it("grants read only for read", () => {
		const resolved = resolve("read");

		expect(resolved.collections["pages"]).toEqual(only(["read"]));
		expect(resolved.globals["banner"]).toEqual(only(["read"]));
		expect(resolved.tools).toEqual({ echo: false });
	});

	it("grants read, write and publish for write", () => {
		const resolved = resolve("write");

		expect(resolved.collections["pages"]).toEqual(
			only(["read", "write", "publish"]),
		);
		expect(resolved.globals["banner"]).toEqual(
			only(["read", "write", "publish"]),
		);
		expect(resolved.tools).toEqual({ echo: false });
	});

	it("adds delete and every tool for everything", () => {
		const resolved = resolve("everything");

		expect(resolved.collections["pages"]).toEqual(
			only(["read", "write", "publish", "delete"]),
		);
		expect(resolved.tools).toEqual({ echo: true });
	});

	it("stays within what the config exposes", () => {
		expect(resolve("everything").collections["my-tags"]).toEqual(
			only(["read"]),
		);
	});

	it("resolves an app preset by its slug-keyed capabilities", () => {
		const resolved = resolve("pages-only");

		expect(resolved.collections["pages"]).toEqual(only(["read", "write"]));
		expect(resolved.collections["my-tags"]).toEqual(only([]));
		expect(resolved.tools).toEqual({ echo: false });
	});

	it.each([undefined, 1, "custom", "constructor"])(
		"is undefined for the unknown preset %j",
		(name) => {
			expect(presetCapabilities(exposed, name)).toBeUndefined();
		},
	);
});

describe("narrowToPermissions", () => {
	const all = {
		read: true,
		write: true,
		publish: true,
		delete: true,
	};
	const capabilities = {
		collections: { pages: all, posts: all, notes: all },
		globals: { banner: { ...all, delete: false } },
		tools: { echo: true },
	};

	it("keeps what Payload allows, with or without a query constraint", () => {
		const narrowed = narrowToPermissions(capabilities, {
			collections: {
				pages: { fields: {}, read: true, update: true, delete: true },
				posts: {
					fields: {},
					read: true,
					update: { permission: true, where: {} },
					delete: true,
				},
			},
			globals: { banner: { fields: {}, read: true, update: true } },
		});

		expect(narrowed.collections["pages"]).toEqual(all);
		expect(narrowed.collections["posts"]).toEqual(all);
		expect(narrowed.globals["banner"]?.write).toBe(true);
		expect(narrowed.tools).toEqual({ echo: true });
	});

	it("drops a capability whose operation is denied, and what depends on it", () => {
		const narrowed = narrowToPermissions(capabilities, {
			collections: {
				pages: { fields: {}, read: true, delete: true },
				posts: { fields: {}, update: true, delete: true },
			},
		});

		expect(narrowed.collections["pages"]).toEqual({
			...all,
			write: false,
			publish: false,
		});
		expect(Object.values(narrowed.collections["posts"]!)).not.toContain(true);
		expect(Object.values(narrowed.collections["notes"]!)).not.toContain(true);
		expect(narrowed.globals["banner"]?.read).toBe(false);
	});
});
