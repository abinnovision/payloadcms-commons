import * as qs from "qs-esm";
import { describe, expect, it } from "vitest";

import { isActiveQuickFilter, isSameWhere, quickFilterQuery } from "./match.js";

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

describe("quickFilterQuery", () => {
	const where = { a: { equals: 1 } };

	it("leaves grouping alone when the bar does not own it", () => {
		const result = quickFilterQuery({ where, groupBy: "status" }, false);

		expect(result).toEqual({ where });
		expect(result).not.toHaveProperty("groupBy");
	});

	it("clears grouping for a where-only filter and sets it for a grouped one", () => {
		expect(quickFilterQuery({ where }, true)).toEqual({ where, groupBy: "" });
		expect(quickFilterQuery({ where, groupBy: "-status" }, true)).toEqual({
			where,
			groupBy: "-status",
		});
	});
});

describe("isActiveQuickFilter", () => {
	const where = { a: { equals: 1 } };

	it("ignores grouping when the bar does not own it", () => {
		expect(
			isActiveQuickFilter({ where }, { where, groupBy: "status" }, false),
		).toBe(true);
	});

	it("treats an empty, undefined and absent grouping as equal", () => {
		const filter = { where };

		expect(isActiveQuickFilter(filter, { where, groupBy: "" }, true)).toBe(
			true,
		);
		expect(
			isActiveQuickFilter(filter, { where, groupBy: undefined }, true),
		).toBe(true);
		expect(isActiveQuickFilter(filter, { where }, true)).toBe(true);
	});

	it("compares the grouping by value, direction included", () => {
		const filter = { where, groupBy: "status" };

		expect(
			isActiveQuickFilter(filter, { where, groupBy: "status" }, true),
		).toBe(true);
		expect(
			isActiveQuickFilter(filter, { where, groupBy: "-status" }, true),
		).toBe(false);
		expect(isActiveQuickFilter(filter, { where }, true)).toBe(false);
	});

	it("is never active when the where differs", () => {
		expect(
			isActiveQuickFilter({ where }, { where: { b: { equals: 1 } } }, true),
		).toBe(false);
	});
});
