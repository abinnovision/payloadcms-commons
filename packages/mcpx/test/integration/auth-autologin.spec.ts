import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient, mcpPost } from "./helpers/mcp.js";
import { bootPayload, seedConnection, USER } from "./helpers/payload.js";
import { gadgets } from "../fixtures/actions.js";

import type { Booted } from "./helpers/payload.js";

describe("the MCP endpoint with admin autologin", () => {
	let booted: Booted;
	let key: string;

	beforeAll(async () => {
		booted = await bootPayload({
			key: "mcpx-integration-autologin",
			admin: { autoLogin: { email: USER.email } },
			collections: [gadgets],
			plugin: { actions: true, collections: { gadgets: true } },
		});
		({ key } = await seedConnection(booted.payload, { user: USER }));
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	it("answers a request without credentials with 401, not as the autologin user", async () => {
		const response = await mcpPost(booted, {
			body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
		});

		expect(response.status).toBe(401);
	});

	it("still serves a valid key", async () => {
		expect((await createMcpClient(booted, key).rpc("tools/list")).status).toBe(
			200,
		);
	});

	it("runs an action as the caller, not as the autologin user", async () => {
		const caller = await seedConnection(booted.payload);
		const { id } = await booted.payload.create({
			collection: "gadgets" as never,
			data: { title: "Gadget" },
			overrideAccess: true,
		});

		const result = await createMcpClient(booted, caller.key).call("runAction", {
			collection: "gadgets",
			action: "echo",
			id,
			args: { note: "hi" },
		});

		expect(result.data["userId"]).toBe(caller.userId);
	});
});
