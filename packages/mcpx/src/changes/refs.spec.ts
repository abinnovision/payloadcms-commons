import { describe, expect, it } from "vitest";

import { mapRefs, refIndex, refsIn } from "./refs.js";

describe("refIndex", () => {
	it("reads the op index of a reference", () => {
		expect(refIndex({ $ref: "#3/id" })).toBe(3);
	});

	it.each([[{ $ref: "#3" }], [{ $ref: "#3/id", extra: 1 }], ["#3/id"], [null]])(
		"ignores %j",
		(value) => {
			expect(refIndex(value)).toBeUndefined();
		},
	);
});

describe("mapRefs and refsIn", () => {
	const value = {
		patches: [
			{ op: "replace", path: "/tags", value: [{ $ref: "#0/id" }, 7] },
			{ op: "replace", path: "/author", value: { $ref: "#1/id" } },
		],
	};

	it("finds every reference in order", () => {
		expect(refsIn(value)).toEqual([0, 1]);
	});

	it("replaces every reference", () => {
		expect(mapRefs(value, (index) => 100 + index)).toEqual({
			patches: [
				{ op: "replace", path: "/tags", value: [100, 7] },
				{ op: "replace", path: "/author", value: 101 },
			],
		});
	});
});
