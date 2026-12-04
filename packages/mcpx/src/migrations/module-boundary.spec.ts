import { walkModuleGraph } from "@internal/test-utils/module-graph";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const entry = resolve(dirname(fileURLToPath(import.meta.url)), "index.ts");

describe('the "./migrations" module boundary', () => {
	// Payload's CLI loads migrations without React or the admin UI.
	it("reaches neither a .tsx file, react nor @payloadcms/ui", () => {
		const { bareSpecifiers, files } = walkModuleGraph(entry);

		expect([...files].some((file) => file.endsWith(".tsx"))).toBe(false);
		expect([...bareSpecifiers]).not.toContain("react");
		expect([...bareSpecifiers]).not.toContain("@payloadcms/ui");
	});
});
