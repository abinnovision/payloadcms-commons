import { describe, expect, it, vi } from "vitest";

import { resolveQuickFilters } from "./resolve.js";

import type { ResolveArgs } from "./resolve.js";
import type { QuickFilter } from "../types.js";

const error = vi.fn();

// Only what the resolver reads is provided.

const args = (searchParams?: ResolveArgs["searchParams"]): ResolveArgs =>
	({
		payload: { logger: { error } },
		user: null,
		i18n: { language: "en", t: (key: string) => `t:${key}` },
		collectionSlug: "posts",
		searchParams,
	}) as unknown as ResolveArgs;

const open = { status: { equals: "open" } };
const mine = { owner: { equals: "7" } };

const filters: QuickFilter[] = [
	{ key: "open", label: "Open", where: open },
	{
		key: "mine",
		label: ({ t }) => `${t("mine" as never)}!`,
		where: ({ collectionSlug }) => ({ owner: { equals: collectionSlug } }),
	},
	{ key: "de", label: { en: "English", de: "Deutsch" }, where: mine },
];

describe("resolveQuickFilters", () => {
	it("resolves static and dynamic wheres and the three label forms", async () => {
		const { filters: resolved } = await resolveQuickFilters(filters, args());

		expect(resolved).toEqual([
			{ key: "open", label: "Open", where: open },
			{ key: "mine", label: "t:mine!", where: { owner: { equals: "posts" } } },
			{ key: "de", label: "English", where: mine },
		]);
	});

	it("logs and skips a filter whose where throws", async () => {
		const broken: QuickFilter = {
			key: "broken",
			label: "Broken",
			where: () => {
				throw new Error("boom");
			},
		};
		const { filters: resolved } = await resolveQuickFilters(
			[broken, filters[0] as QuickFilter],
			args(),
		);

		expect(resolved.map((filter) => filter.key)).toEqual(["open"]);
		expect(error).toHaveBeenCalledWith(
			expect.objectContaining({ err: expect.any(Error) }),
			expect.stringContaining('"broken"'),
		);
	});

	it("applies a static deep link and strips the param", async () => {
		const { initial } = await resolveQuickFilters(
			filters,
			args({ quickFilter: "open" }),
		);

		expect(initial).toEqual({ where: open, strip: true });
	});

	it("applies a dynamic deep link, which wins over a where in the URL", async () => {
		const { initial } = await resolveQuickFilters(
			filters,
			args({ quickFilter: "mine", "where[a][equals]": "1" }),
		);

		expect(initial).toEqual({
			where: { owner: { equals: "posts" } },
			strip: true,
		});
	});

	const grouped: QuickFilter = {
		key: "grouped",
		label: "Grouped",
		where: open,
		groupBy: "status",
	};

	it("carries groupBy on a grouped filter and omits it otherwise", async () => {
		const { filters: resolved } = await resolveQuickFilters(
			[grouped, filters[0] as QuickFilter],
			args(),
		);

		expect(resolved[0]).toHaveProperty("groupBy", "status");
		expect(resolved[1]).not.toHaveProperty("groupBy");
	});

	it("applies the grouping of a deep link", async () => {
		const { initial } = await resolveQuickFilters(
			[grouped],
			args({ quickFilter: "grouped" }),
		);

		expect(initial).toEqual({ where: open, groupBy: "status", strip: true });
	});

	it("applies the grouping of the default only when the URL has no where", async () => {
		const groupedDefault = [{ ...grouped, default: true }];
		const unfiltered = await resolveQuickFilters(groupedDefault, args());
		const filtered = await resolveQuickFilters(
			groupedDefault,
			args({ "where[a][equals]": "1" }),
		);

		expect(unfiltered.initial.groupBy).toBe("status");
		expect(filtered.initial.where).toBeUndefined();
		expect(filtered.initial.groupBy).toBeUndefined();
	});

	const withDefault: QuickFilter[] = [
		{ ...(filters[0] as QuickFilter), default: true },
		filters[1] as QuickFilter,
	];

	it("falls back to the default for an unknown key when unfiltered", async () => {
		const result = await resolveQuickFilters(
			withDefault,
			args({ quickFilter: "nope" }),
		);

		expect(result.defaultKey).toBe("open");
		expect(result.initial).toEqual({ where: open, strip: true });
	});

	it("applies the default only when the URL has no where", async () => {
		const unfiltered = await resolveQuickFilters(withDefault, args());
		const filtered = await resolveQuickFilters(
			withDefault,
			args({ "where[a][equals]": "1" }),
		);

		expect(unfiltered.initial).toEqual({ where: open, strip: false });
		expect(filtered.initial).toEqual({ where: undefined, strip: false });
	});

	it("leaves out hidden filters, their default and their deep link", async () => {
		const where = vi.fn(() => open);
		const {
			filters: resolved,
			defaultKey,
			initial,
		} = await resolveQuickFilters(
			[
				{ key: "open", label: "Open", where, default: true, hidden: true },
				{ ...(filters[1] as QuickFilter), hidden: () => Promise.resolve(true) },
				{ ...(filters[2] as QuickFilter), hidden: () => false },
			],
			args({ quickFilter: "mine" }),
		);

		expect(resolved.map((filter) => filter.key)).toEqual(["de"]);
		expect(where).not.toHaveBeenCalled();
		expect(defaultKey).toBeUndefined();
		expect(initial).toEqual({ where: undefined, strip: true });
	});

	it("applies nothing without a default", async () => {
		const { initial, defaultKey } = await resolveQuickFilters(
			filters,
			args({ quickFilter: "nope" }),
		);

		expect(defaultKey).toBeUndefined();
		expect(initial).toEqual({ where: undefined, strip: true });
	});
});
