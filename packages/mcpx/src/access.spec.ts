import { describe, expect, it } from "vitest";

import { combineAccess, ensureAccessWrapped, wrapAccess } from "./access.js";
import { parseScopes } from "./scopes.js";
import { withTrashIntent } from "./write/publish-intent.js";
import { entity } from "../test/builders/env.js";

import type { Access, AccessArgs, Payload } from "payload";

const BUILTIN = ["read", "write", "publish", "delete"];

// Payload 4 adds `slug` to the arguments, which the wrapper does not read.
const argsFor = (scopes?: string): AccessArgs =>
	({
		req: {
			user: { id: 1 },
			context:
				scopes === undefined
					? {}
					: { mcpx: { scopes: parseScopes(scopes, BUILTIN).scopes } },
		},
	}) as unknown as AccessArgs;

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
		expect(await wrapAccess(own, "update", false)(argsFor())).toBe(mine);
		expect(await wrapAccess(undefined, "read", false)(argsFor())).toBe(true);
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
				await wrapAccess(() => true, operation, true)(argsFor(scopes)),
			).toBe(allowed);
		},
	);

	it("lets delete stand in for write only on a marked trash move", async () => {
		const update = wrapAccess(() => true, "update", true);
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
			)(withData(withTrashIntent({ deletedAt: now }))),
		).toBe(false);
	});

	it("narrows the original result by the added access, never widens it", async () => {
		const added: Access = () => published;

		expect(await wrapAccess(own, "update", added)(argsFor("write"))).toEqual({
			and: [mine, published],
		});
		expect(
			await wrapAccess(() => false, "update", true)(argsFor("write")),
		).toBe(false);
		expect(await wrapAccess(own, "update", () => true)(argsFor("read"))).toBe(
			false,
		);
	});

	it("keeps the symbol marks of the original", () => {
		const mark = Symbol("mark");
		const marked = Object.assign(() => true, { [mark]: true });

		expect((wrapAccess(marked, "read", true) as never)[mark]).toBe(true);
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
});
