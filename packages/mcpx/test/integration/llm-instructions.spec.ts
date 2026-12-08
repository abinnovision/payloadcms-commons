import { payloadMajor } from "@internal/test-utils/payload-major";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";

import type { McpClient } from "./helpers/mcp.js";
import type { Booted } from "./helpers/payload.js";
import type { CollectionConfig, GlobalConfig } from "payload";

const isV4 = payloadMajor() === 4;

const MEMOS_TEXT = "Keep memo titles short.";
const SETTINGS_TEXT = "Settings are shared by every page.";

// The key only exists on Payload 4 types.
const withInstructions = <Config extends object>(
	config: Config,
	llmInstructions: string,
): Config => Object.assign(config, { llmInstructions });

const collections = (): CollectionConfig[] => [
	withInstructions<CollectionConfig>(
		{ slug: "memos", fields: [{ name: "title", type: "text" }] },
		MEMOS_TEXT,
	),
];

const globals = (): GlobalConfig[] => [
	withInstructions<GlobalConfig>(
		{ slug: "settings", fields: [{ name: "siteName", type: "text" }] },
		SETTINGS_TEXT,
	),
];

const root = (data: unknown): Record<string, unknown> =>
	(data as Record<string, unknown>[])[0]!;

describe("llm instructions", () => {
	let booted: Booted;
	let mcp: McpClient;

	beforeAll(async () => {
		booted = await bootPayload({
			key: "mcpx-integration-llm-instructions",
			collections: collections(),
			globals: globals(),
			plugin: { collections: { memos: true }, globals: { settings: true } },
		});

		mcp = createMcpClient(booted, (await seedConnection(booted.payload)).key);
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	it("returns configured instructions on the root node", async () => {
		const result = await mcp.call("describeSchema", { collection: "memos" });

		expect(result.isError).toBe(false);
		expect(root(result.data)["instructions"]).toBe(
			isV4 ? MEMOS_TEXT : undefined,
		);
	});

	it("returns configured instructions of a global", async () => {
		const result = await mcp.call("describeSchema", { global: "settings" });

		expect(result.isError).toBe(false);
		expect(root(result.data)["instructions"]).toBe(
			isV4 ? SETTINGS_TEXT : undefined,
		);
	});

	it("leaves instructions off when the root is not requested", async () => {
		const result = await mcp.call("describeSchema", {
			collection: "memos",
			paths: ["/title"],
		});

		expect(result.isError).toBe(false);
		expect(JSON.stringify(result.data)).not.toContain("instructions");
	});

	it("does not list the instructions collection", async () => {
		const capabilities = await mcp.call("listCapabilities");

		expect(JSON.stringify(capabilities.data)).not.toContain(
			"payload-llm-instructions",
		);
	});
});
