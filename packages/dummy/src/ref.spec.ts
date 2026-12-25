import { describe, expect, it } from "vitest";

import { describeRef, polyRef, ref, isDummyRef } from "./ref.js";

describe("ref", () => {
	it("names a collection and a key", () => {
		expect(ref("authors", "ada")).toEqual({
			__dummyRef: "id",
			collection: "authors",
			key: "ada",
		});
	});
});

describe("polyRef", () => {
	it("is distinguishable from an id ref", () => {
		expect(polyRef("authors", "ada").__dummyRef).toBe("polymorphic");
	});

	it("takes another ref in place of a collection and a key", () => {
		expect(polyRef(ref("authors", "ada"))).toEqual(polyRef("authors", "ada"));
	});
});

describe("isDummyRef", () => {
	it("accepts both kinds", () => {
		expect(isDummyRef(ref("a", "b"))).toBe(true);
		expect(isDummyRef(polyRef("a", "b"))).toBe(true);
	});

	it("rejects a look-alike and anything that is not an object", () => {
		expect(isDummyRef({ __dummyRef: "other", collection: "a", key: "b" })).toBe(
			false,
		);
		expect(isDummyRef({ collection: "a", key: "b" })).toBe(false);
		expect(isDummyRef(null)).toBe(false);
		expect(isDummyRef("ref")).toBe(false);
	});

	it("survives structuredClone, because the brand is a string", () => {
		expect(isDummyRef(structuredClone(ref("a", "b")))).toBe(true);
	});

	it("survives a JSON round trip", () => {
		expect(isDummyRef(JSON.parse(JSON.stringify(ref("a", "b"))))).toBe(true);
	});
});

describe("describeRef", () => {
	it("reads as collection and quoted key", () => {
		expect(describeRef(ref("authors", "ada"))).toBe('authors:"ada"');
	});

	it("reads as every part of a key with several fields", () => {
		expect(
			describeRef(
				ref("rounds", {
					kind: "fitting",
					season: ref("seasons", "ss27"),
					number: 1,
					venue: null,
				}),
			),
		).toBe(
			'rounds:(kind: "fitting", season: seasons:"ss27", number: 1, venue: null)',
		);
	});
});
