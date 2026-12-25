import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { hash, hashFile } from "./hash.js";
import { polyRef, ref } from "./ref.js";

describe("hash", () => {
	/* A stored record holds this value, so a change of it rewrites every document. */
	it("stays the same across versions", () => {
		expect(
			hash({ data: { title: "A", to: ref("pages", "/") }, file: "f" }),
		).toBe("3d28d8fade989809f7e9e581b90cf443fc1a5584007be06550cb1929cda83012");
		expect(
			hash({ to: ref("pages", "/") }, () => ({ id: 1, createdAt: "a" })),
		).toBe("0170d77756fc03d594704666f3e63c2bfd7767296659559a5ce58dbc351f01ac");
	});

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

describe("hashFile", () => {
	it("reads a path and a file from memory with the same bytes alike", async () => {
		const file = fileURLToPath(import.meta.url);

		expect(
			await hashFile({
				name: "other.txt",
				data: readFileSync(file),
				mimetype: "text/plain",
			}),
		).toBe(await hashFile(file));
	});
});
