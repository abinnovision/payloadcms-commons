import { fileURLToPath } from "node:url";
import { defineProject } from "vitest/config";

// Absolute pattern so the project selects the same files whether vitest runs
// from the repo root or from the package directory.
const here = fileURLToPath(new URL(".", import.meta.url));

export default defineProject({
	test: {
		name: "@abinnovision/payloadcms-hatchet#e2e",
		include: [`${here}**/*.spec.ts`],
		globalSetup: [`${here}global-setup.ts`],
		environment: "node",
		testTimeout: 60_000,
		hookTimeout: 180_000,
		fileParallelism: false,
		// The package tests against Payload 4 while the repository root holds
		// Payload 3, so Payload's version check would flag the root's
		// `@payloadcms/*` packages from its background task.
		env: { PAYLOAD_DISABLE_DEPENDENCY_CHECKER: "true" },
	},
});
