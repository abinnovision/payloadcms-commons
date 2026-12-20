import { describe, expect, it } from "vitest";

import { mcpxSettingsOf } from "./settings.js";
import { buildFixtureConfig } from "../test/fixtures/config.js";

import type { Config, Plugin } from "payload";

type Settings = ReturnType<typeof mcpxSettingsOf>;

// The settings a plugin running after mcpx reads from a spread copy of the config.
const settingsAfterMcpx = async (
	overrides: Parameters<typeof buildFixtureConfig>[0] = {},
): Promise<Settings> => {
	let settings: Settings | undefined;
	// Payload runs plugins by `order`; mcpx has 100.
	const reader: Plugin = Object.assign(
		(config: Config) => {
			settings = mcpxSettingsOf({ ...config });

			return config;
		},
		{ order: 200 },
	);

	await buildFixtureConfig({ ...overrides, plugins: [reader] });

	return settings!;
};

describe("mcpxSettingsOf", () => {
	it("reads the settings mcpx stamped, through a spread", async () => {
		expect(await settingsAfterMcpx()).toEqual({
			userCollection: "users",
			endpointPath: "/mcpx",
			mcpPath: "/api/mcpx",
		});
	});

	it("reads a custom endpoint path", async () => {
		expect(
			await settingsAfterMcpx({ plugin: { endpoint: { path: "/mcp" } } }),
		).toMatchObject({ endpointPath: "/mcp", mcpPath: "/api/mcp" });
	});

	it("builds mcpPath below routes.api", async () => {
		expect(
			(await settingsAfterMcpx({ routes: { api: "/cms-api" } })).mcpPath,
		).toBe("/cms-api/mcpx");
	});

	it("refuses a config mcpx did not build", () => {
		expect(() => mcpxSettingsOf({})).toThrow(
			"mcpxSettingsOf found no mcpx settings on the config. Install mcpxPlugin before this plugin.",
		);
	});
});
