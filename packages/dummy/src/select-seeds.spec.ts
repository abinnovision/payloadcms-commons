import { describe, expect, it } from "vitest";

import { selectSeeds } from "./select-seeds.js";

import type { DummySeed } from "./types.js";

const seeds = (...ids: string[]): readonly DummySeed[] =>
	ids.map((id) => ({ id, entries: () => [] }));

const ids = (selected: readonly DummySeed[]): string[] =>
	selected.map((seed) => seed.id);

describe("selectSeeds", () => {
	const all = seeds("b", "a", "c");

	it("keeps every seed in the order given when nothing is named", () => {
		expect(ids(selectSeeds(all, undefined))).toEqual(["b", "a", "c"]);
		expect(ids(selectSeeds(all, []))).toEqual(["b", "a", "c"]);
	});

	it("keeps only the named seeds, in run order", () => {
		expect(ids(selectSeeds(all, ["c", "b"]))).toEqual(["b", "c"]);
	});

	it("refuses an id that is not declared", () => {
		expect(() => selectSeeds(all, ["nope"])).toThrow(
			/No seed named "nope"\. Declared seeds: b, a, c/,
		);
	});

	it("refuses a duplicate id, also of a seed that is not named", () => {
		expect(() => selectSeeds(seeds("a", "a", "b"), ["b"])).toThrow(
			/"a" is declared twice/,
		);
	});

	it("refuses an empty id", () => {
		expect(() => selectSeeds(seeds(""), undefined)).toThrow(/empty id/);
	});
});
