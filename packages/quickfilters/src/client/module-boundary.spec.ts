import { walkModuleGraph } from "@internal/test-utils/module-graph";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = resolve(dirname(fileURLToPath(import.meta.url)), "..");

describe("module boundary", () => {
	it("the client entry reaches only the admin UI, React and payload/shared", () => {
		expect(
			[
				...walkModuleGraph(resolve(src, "client/index.ts")).bareSpecifiers,
			].sort(),
		).toEqual(["@payloadcms/ui", "payload/shared", "react"]);
	});

	it("walks into the bar (sanity check against a vacuous pass)", () => {
		const { files } = walkModuleGraph(resolve(src, "client/index.ts"));

		expect(
			[...files].some((file) => file.endsWith("QuickFiltersBar.tsx")),
		).toBe(true);
	});

	it("the `.` entry reaches neither React nor the admin UI at runtime", () => {
		const specifiers = [
			...walkModuleGraph(resolve(src, "index.ts")).bareSpecifiers,
		];

		expect(
			specifiers.filter((name) => /^(react|@payloadcms\/ui)/.test(name)),
		).toEqual([]);
	});
});
