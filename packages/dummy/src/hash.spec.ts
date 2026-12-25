import { describe, expect, it } from "vitest";

import { hash } from "./hash.js";
import { polyRef, ref } from "./ref.js";

describe("hash", () => {
	it("ignores the order of object keys, at every depth", () => {
		expect(hash({ a: 1, b: { c: 2, d: 3 } })).toBe(
			hash({ b: { d: 3, c: 2 }, a: 1 }),
		);
	});

	it("respects the order of an array", () => {
		expect(hash(["a", "b"])).not.toBe(hash(["b", "a"]));
	});

	it("reads a date as its ISO string", () => {
		expect(hash({ at: new Date("2026-01-01") })).toBe(
			hash({ at: "2026-01-01T00:00:00.000Z" }),
		);
	});

	it("reads an undefined value as an absent one, unlike null", () => {
		expect(hash({ a: 1, b: undefined })).toBe(hash({ a: 1 }));
		expect(hash({ a: 1, b: null })).not.toBe(hash({ a: 1 }));
	});

	it("reads a ref by its collection, key and kind", () => {
		const expected = hash({ to: ref("pages", "/") });

		expect(hash({ to: ref("pages", "/") })).toBe(expected);
		expect(hash({ to: ref("pages", "/about") })).not.toBe(expected);
		expect(hash({ to: ref("posts", "/") })).not.toBe(expected);
		expect(hash({ to: polyRef("pages", "/") })).not.toBe(expected);
	});

	it("reads a ref by its target where one is known", () => {
		const data = { to: ref("pages", "/") };
		const first = hash(data, () => ({ id: 1, createdAt: "a" }));

		expect(hash(data, () => ({ id: 1, createdAt: "a" }))).toBe(first);
		expect(hash(data, () => ({ id: 1, createdAt: "b" }))).not.toBe(first);
		expect(hash(data, () => undefined)).toBe(hash(data));
	});
});
