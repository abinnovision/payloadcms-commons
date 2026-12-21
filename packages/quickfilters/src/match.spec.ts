import * as qs from "qs-esm";
import { describe, expect, it } from "vitest";

import { isSameWhere } from "./match.js";

import type { Where } from "payload";

/** Mirrors Payload's `parseSearchParams`. */
const fromUrl = (where: Where): Where =>
	qs.parse(qs.stringify({ where }), { depth: 10, ignoreQueryPrefix: true })[
		"where"
	] as Where;

const range = (count: number) =>
	Array.from({ length: count }, (_, i) => `v${String(i)}`);

const cases: Record<string, Where> = {
	plain: { a: { equals: 1 } },
	and: { and: [{ a: { equals: "x" } }, { b: { equals: "y" } }] },
	or: { or: [{ a: { equals: "x" } }, { b: { equals: "y" } }] },
	"or > and": {
		or: [
			{ and: [{ a: { equals: "x" } }, { b: { equals: "y" } }] },
			{ and: [{ c: { equals: "z" } }] },
		],
	},
	number: { count: { greater_than: 5 } },
	boolean: { flag: { equals: true } },
	exists: { image: { exists: true } },
	"in (3)": { status: { in: range(3) } },
	"in (25)": { status: { in: range(25) } },
	date: { createdAt: { greater_than: new Date("2026-01-01T00:00:00.000Z") } },
};

describe("isSameWhere", () => {
	it.each(Object.entries(cases))(
		"%s matches itself and its URL form",
		(_, where) => {
			expect(isSameWhere(where, where)).toBe(true);
			expect(isSameWhere(where, fromUrl(where))).toBe(true);
			expect(isSameWhere(fromUrl(where), where)).toBe(true);
		},
	);

	it("does not match a different value", () => {
		expect(
			isSameWhere({ a: { equals: 1 } }, fromUrl({ a: { equals: 2 } })),
		).toBe(false);
	});

	it("does not match a different operator", () => {
		expect(
			isSameWhere({ a: { equals: 1 } }, fromUrl({ a: { not_equals: 1 } })),
		).toBe(false);
	});

	it("treats empty and undefined as equal, and never equal to a filter", () => {
		expect(isSameWhere(undefined, {})).toBe(true);
		expect(isSameWhere(undefined, { a: { equals: 1 } })).toBe(false);
	});
});
