import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("package exports", () => {
	it("lists only the root, admin, changes, local and upstream entrypoints", () => {
		const { exports } = JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		) as { exports: Record<string, unknown> };

		expect(Object.keys(exports)).toEqual([
			".",
			"./admin",
			"./changes",
			"./local",
			"./upstream",
		]);
	});
});
