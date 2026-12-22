import { describe, expect, it } from "vitest";

import { QUICK_FILTERS_COMPONENT, quickFiltersPlugin } from "./plugin.js";

import type { QuickFilter } from "./types.js";
import type { CollectionConfig, Config, CustomComponent } from "payload";

const filter = (
	key: string,
	extra: Partial<QuickFilter> = {},
): QuickFilter => ({
	key,
	label: key,
	where: {},
	...extra,
});

const collection = (
	slug: string,
	quickFilters?: QuickFilter[],
	beforeListTable?: CustomComponent[],
): CollectionConfig => ({
	slug,
	fields: [],
	...(quickFilters && { custom: { quickFilters } }),
	...(beforeListTable && { admin: { components: { beforeListTable } } }),
});

// A bare config is enough for the plugin; the cast skips the required db and secret.

const base = { collections: [] } as unknown as Config;

const run = async (config: Partial<Config> = {}): Promise<Config> =>
	await quickFiltersPlugin()({ ...base, ...config });

describe("quickFiltersPlugin", () => {
	it("has a slug and injects the path the ./rsc export serves", () => {
		expect(quickFiltersPlugin().slug).toBe("quickfilters");
		expect(QUICK_FILTERS_COMPONENT).toBe(
			"@abinnovision/payloadcms-quickfilters/rsc#QuickFilters",
		);
	});

	it("leaves collections without filters untouched", async () => {
		const plain = collection("plain");
		const empty = collection("empty", []);
		const result = await run({ collections: [plain, empty] });

		expect(result.collections?.[0]).toBe(plain);
		expect(result.collections?.[1]).toBe(empty);
	});

	it("adds the bar once when the plugin runs twice", async () => {
		const once = await run({
			collections: [collection("posts", [filter("a")])],
		});
		const twice = await run(once);

		expect(twice.collections?.[0]?.admin?.components?.beforeListTable).toEqual([
			QUICK_FILTERS_COMPONENT,
		]);
	});

	it.each([
		["nothing", undefined, []],
		["existing entries", ["a#A", "b#B"], ["a#A", "b#B"]],
	])("prepends the bar before %s", async (_, existing, kept) => {
		const result = await run({
			collections: [collection("posts", [filter("a")], existing)],
		});

		expect(result.collections?.[0]?.admin?.components?.beforeListTable).toEqual(
			[QUICK_FILTERS_COMPONENT, ...kept],
		);
	});

	it.each([
		["an empty key", [filter("")], /non-empty/],
		["duplicate keys", [filter("a"), filter("a")], /duplicate.*"a"/],
		[
			"two defaults",
			[filter("a", { default: true }), filter("b", { default: true })],
			/at most one/,
		],
	])("rejects %s and names the collection", async (_, filters, message) => {
		await expect(
			run({ collections: [collection("posts", filters)] }),
		).rejects.toThrow(message);
		await expect(
			run({ collections: [collection("posts", filters)] }),
		).rejects.toThrow(/\[payloadcms-quickfilters\] posts:/);
	});

	it.each(["status", "-status"])("accepts groupBy %s", async (groupBy) => {
		await expect(
			run({ collections: [collection("posts", [filter("a", { groupBy })])] }),
		).resolves.toBeDefined();
	});

	it.each(["", "-", 123 as never])(
		"rejects groupBy %j and names the filter",
		async (groupBy) => {
			await expect(
				run({
					collections: [collection("posts", [filter("a", { groupBy })])],
				}),
			).rejects.toThrow(/\[payloadcms-quickfilters\] posts: .*"a".*groupBy/);
		},
	);

	it("rejects a missing label", async () => {
		// @ts-expect-error `label` is required
		const noLabel: QuickFilter = { key: "a", where: {} };

		await expect(
			run({ collections: [collection("posts", [noLabel])] }),
		).rejects.toThrow(/"a" needs a `label`/);
	});

	it("adds en and de translations and keeps the app's, which win", async () => {
		const result = await run({
			i18n: {
				translations: {
					en: { quickFilters: { all: "Everything" }, app: { title: "T" } },
					fr: { app: { title: "Titre" } },
				},
			},
		});
		const translations = result.i18n?.translations as Record<
			string,
			Record<string, Record<string, string>>
		>;

		expect(translations["en"]?.["quickFilters"]).toEqual({
			all: "Everything",
			label: "Quick filters",
		});
		expect(translations["en"]?.["app"]).toEqual({ title: "T" });
		expect(translations["de"]?.["quickFilters"]).toEqual({
			all: "Alle",
			label: "Schnellfilter",
		});
		expect(translations["fr"]).toEqual({ app: { title: "Titre" } });
	});
});
