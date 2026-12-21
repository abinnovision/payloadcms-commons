import { describe, expect, it } from "vitest";

import "./types.js";

import type { CollectionConfig } from "payload";

describe("custom.quickFilters typing", () => {
	it("accepts valid filters", () => {
		const valid: CollectionConfig = {
			slug: "posts",
			fields: [],
			custom: {
				quickFilters: [
					{ key: "a", label: "A", where: { title: { equals: "x" } } },
					{ key: "b", label: { en: "B" }, where: () => ({}) },
				],
			},
		};

		expect(valid.custom?.quickFilters).toHaveLength(2);
	});

	it("rejects a missing key and a where returning a string", () => {
		const invalid: CollectionConfig = {
			slug: "posts",
			fields: [],
			custom: {
				quickFilters: [
					// @ts-expect-error `key` is required
					{ label: "A", where: {} },
					// @ts-expect-error `where` must return a Where
					{ key: "b", label: "B", where: () => "title" },
				],
			},
		};

		expect(invalid.custom?.quickFilters).toHaveLength(2);
	});
});
