import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";
import { bulletin, echoCalls, gadgets } from "../fixtures/actions.js";

import type { McpClient } from "./helpers/mcp.js";
import type { Booted } from "./helpers/payload.js";

describe("annotated endpoints while actions is off", () => {
	let booted: Booted;
	let mcp: McpClient;

	beforeAll(async () => {
		booted = await bootPayload({
			key: "mcpx-integration-actions-off",
			collections: [gadgets],
			globals: [bulletin],
			plugin: {
				collections: { gadgets: true, tags: true },
				globals: { bulletin: true },
			},
		});
		mcp = createMcpClient(booted, (await seedConnection(booted.payload)).key);
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	it("does not register runAction", async () => {
		expect(await mcp.names()).not.toContain("runAction");
	});

	it("refuses a runAction call without running the handler", async () => {
		const { id } = await booted.payload.create({
			collection: "gadgets" as never,
			data: { title: "Gadget" },
			overrideAccess: true,
		});
		const before = echoCalls.count;

		const result = await mcp.call("runAction", {
			collection: "gadgets",
			action: "echo",
			id,
			args: { note: "hi" },
		});

		expect(result.isError || result.rpcError !== undefined).toBe(true);
		expect(echoCalls.count).toBe(before);
	});

	it("lists no actions", async () => {
		const { data } = await mcp.call("listCapabilities");
		const entry = (
			data["collections"] as { slug: string; actions?: unknown }[]
		).find((candidate) => candidate.slug === "gadgets");

		expect(entry).toBeDefined();
		expect(entry).not.toHaveProperty("actions");
	});
});
