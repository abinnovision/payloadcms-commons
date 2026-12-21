import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { MCPX_VERSION } from "./version.js";

describe("version", () => {
	it("matches the version in package.json", () => {
		const { version } = JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		) as { version: string };

		expect(MCPX_VERSION).toBe(version);
	});
});
