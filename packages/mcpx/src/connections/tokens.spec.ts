import { describe, expect, it } from "vitest";

import {
	formatGrantToken,
	hashGrantSecret,
	parseGrantToken,
	sameGrantHash,
} from "./tokens.js";

const SECRET = "a".repeat(42) + "_";

describe("parseGrantToken", () => {
	it("reads back what formatGrantToken wrote", () => {
		expect(parseGrantToken(formatGrantToken("rt", 42, SECRET))).toEqual({
			kind: "rt",
			id: "42",
			secret: SECRET,
		});
		expect(parseGrantToken(formatGrantToken("at", "0f3c-9a", SECRET))).toEqual({
			kind: "at",
			id: "0f3c-9a",
			secret: SECRET,
		});
	});

	it.each([
		["an empty string", ""],
		["an unknown kind", `mcpx_xx_1.${SECRET}`],
		["a missing id", `mcpx_rt_.${SECRET}`],
		["an id over 64 characters", `mcpx_rt_${"1".repeat(65)}.${SECRET}`],
		["an id with a dot", `mcpx_rt_1.2.${SECRET}`],
		["a short secret", `mcpx_rt_1.${SECRET.slice(1)}`],
		["a long secret", `mcpx_rt_1.${SECRET}a`],
		["a secret outside base64url", `mcpx_rt_1.${"+".repeat(43)}`],
		["another prefix", `other_rt_1.${SECRET}`],
		["surrounding space", ` mcpx_rt_1.${SECRET}`],
		["a trailing newline", `mcpx_rt_1.${SECRET}\n`],
	])("refuses %s", (_, token) => {
		expect(parseGrantToken(token)).toBeNull();
	});
});

describe("hashGrantSecret", () => {
	it("is the hex sha256 of the secret", () => {
		expect(hashGrantSecret("abc")).toBe(
			"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
		);
	});
});

describe("sameGrantHash", () => {
	it("matches only the same string hash", () => {
		const hash = hashGrantSecret(SECRET);

		expect(sameGrantHash(hash, hash)).toBe(true);
		expect(sameGrantHash(hash, hashGrantSecret("other"))).toBe(false);
		expect(sameGrantHash(hash, hash.slice(1))).toBe(false);
		expect(sameGrantHash(hash, null)).toBe(false);
	});
});
