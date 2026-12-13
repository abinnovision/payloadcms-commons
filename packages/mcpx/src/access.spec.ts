import { describe, expect, it } from "vitest";

import {
	allowsDocument,
	combineAccess,
	ensureAccessWrapped,
	wrapAccess,
} from "./access.js";
import { parseScopes } from "./scopes.js";
import { withTrashIntent } from "./write/publish-intent.js";
import { entity } from "../test/builders/env.js";

import type { McpxAllow } from "./types.js";
import type { Access, AccessArgs, Payload } from "payload";

const BUILTIN = ["read", "write", "publish", "delete"];

// Payload 4 adds `slug` to the arguments, which the wrapper does not read.
const argsFor = (scopes?: string, allow?: McpxAllow): AccessArgs =>
	({
		req: {
			user: { id: 1 },
			context:
				scopes === undefined
					? {}
					: {
							mcpx: { scopes: parseScopes(scopes, BUILTIN).scopes, allow },
						},
		},
	}) as unknown as AccessArgs;

const pages = { kind: "collection", slug: "pages" } as const;
const mine = { author: { equals: 1 } };
const published = { _status: { equals: "published" } };

describe("combineAccess", () => {
	it.each([
		[true, true, true],
		[true, false, false],
		[false, mine, false],
		[mine, true, mine],
		[true, mine, mine],
		[mine, published, { and: [mine, published] }],
	])("combines %j and %j to %j", (left, right, expected) => {
		expect(combineAccess(left, right)).toEqual(expected);
	});
});

describe("wrapAccess", () => {
	const own: Access = () => mine;

	it("passes the original result through off MCP", async () => {
		expect(await wrapAccess(own, "update", false, pages)(argsFor())).toBe(mine);
		expect(await wrapAccess(undefined, "read", false, pages)(argsFor())).toBe(
			true,
		);
	});

	it.each([
		["read", "read", true],
		["read", "write", true],
		["create", "read", false],
		["update", "read", false],
		["update", "write", true],
		["delete", "publish", false],
		["delete", "read delete", true],
	] as const)(
		"%s on a %s connection is allowed: %s",
		async (operation, scopes, allowed) => {
			expect(
				await wrapAccess(() => true, operation, true, pages)(argsFor(scopes)),
			).toBe(allowed);
		},
	);

	it("lets delete stand in for write only on a marked trash move", async () => {
		const update = wrapAccess(() => true, "update", true, pages);
		const withData = (data: object): AccessArgs => ({
			...argsFor("read delete"),
			data,
		});
		const now = new Date().toISOString();

		expect(await update(withData(withTrashIntent({ deletedAt: now })))).toBe(
			true,
		);
		expect(await update(withData({ deletedAt: now }))).toBe(false);
		expect(await update(withData(withTrashIntent({ deletedAt: null })))).toBe(
			false,
		);
		expect(
			await wrapAccess(
				() => true,
				"create",
				true,
				pages,
			)(withData(withTrashIntent({ deletedAt: now }))),
		).toBe(false);
	});

	it("narrows the original result by the added access, never widens it", async () => {
		const added: Access = () => published;

		expect(
			await wrapAccess(own, "update", added, pages)(argsFor("write")),
		).toEqual({
			and: [mine, published],
		});
		expect(
			await wrapAccess(() => false, "update", true, pages)(argsFor("write")),
		).toBe(false);
		expect(
			await wrapAccess(own, "update", () => true, pages)(argsFor("read")),
		).toBe(false);
	});

	it.each([
		[{ collections: ["pages"] }, "collection", true],
		[{ collections: ["posts"] }, "collection", false],
		[{ globals: ["pages"] }, "collection", false],
		[{}, "collection", false],
		[{ globals: ["pages"] }, "global", true],
		[{ collections: ["pages"] }, "global", false],
	] as const)(
		"with the allowlist %j, a %s is allowed: %s",
		async (allow, kind, allowed) => {
			const read = wrapAccess(() => true, "read", true, {
				kind,
				slug: "pages",
			});

			expect(await read(argsFor("read", allow))).toBe(allowed);
		},
	);

	it("keeps the symbol marks of the original", () => {
		const mark = Symbol("mark");
		const marked = Object.assign(() => true, { [mark]: true });

		expect((wrapAccess(marked, "read", true, pages) as never)[mark]).toBe(true);
	});
});

describe("ensureAccessWrapped", () => {
	it("wraps each exposed entity once per config", () => {
		const read: Access = () => true;
		const config = {
			collections: [
				{ slug: "pages", access: { read } },
				{ slug: "hidden", access: { read } },
			],
			globals: [{ slug: "settings", access: { read } }],
		};
		const payload = { config } as unknown as Payload;
		const exposure = {
			collections: [entity("pages")],
			globals: [entity("settings")],
		};

		ensureAccessWrapped(payload, exposure);

		const [pages, hidden] = config.collections;
		const wrapped = pages!.access.read;

		expect(wrapped).not.toBe(read);
		expect(hidden!.access.read).toBe(read);
		expect(config.globals[0]!.access.read).not.toBe(read);

		ensureAccessWrapped(payload, exposure);

		expect(pages!.access.read).toBe(wrapped);
	});

	it("wraps globals that share one access object apart", async () => {
		const shared = { read: () => true, update: () => true };
		const config = {
			collections: [],
			globals: [
				{ slug: "header", access: shared },
				{ slug: "footer", access: shared },
			],
		};
		const payload = { config } as unknown as Payload;

		ensureAccessWrapped(payload, {
			collections: [],
			globals: [
				entity("header"),
				entity("footer", {
					access: { ...entity("footer").access, publish: false },
				}),
			],
		});

		const req = {
			...argsFor("read write publish", { globals: ["header"] }).req,
			payload,
		};
		const allows = (slug: string, operation: "read" | "publish") =>
			allowsDocument(req, { kind: "global", slug }, operation);

		expect(await allows("header", "publish")).toBe(true);
		expect(await allows("footer", "publish")).toBe(false);
		expect(await allows("header", "read")).toBe(true);
		expect(await allows("footer", "read")).toBe(false);
	});

	it("wraps validate like update and moves a read Where onto versions", async () => {
		const config = {
			collections: [
				{
					slug: "pages",
					access: {
						readVersions: (() => true) as Access,
						validate: (() => true) as Access,
					},
				},
			],
			globals: [],
		};

		ensureAccessWrapped({ config } as unknown as Payload, {
			collections: [
				entity("pages", {
					access: { ...entity("pages").access, read: () => published },
				}),
			],
			globals: [],
		});

		const { validate, readVersions } = config.collections[0]!.access;

		expect(await validate(argsFor("read"))).toBe(false);
		expect(await validate(argsFor("write"))).toBe(true);
		expect(await readVersions(argsFor("read"))).toEqual({
			"version._status": { equals: "published" },
		});
	});
});
