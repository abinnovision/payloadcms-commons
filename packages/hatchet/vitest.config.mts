import { defineProject } from "vitest/config";

export default defineProject({
	test: {
		name: "@abinnovision/payloadcms-hatchet#unit",
		include: ["src/**/*.spec.ts"],
		environment: "node",
		// The package tests against Payload 4 while the repository root holds
		// Payload 3, so Payload's version check would flag the root's
		// `@payloadcms/*` packages from its background task.
		env: { PAYLOAD_DISABLE_DEPENDENCY_CHECKER: "true" },
	},
});
