import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient, mcpPost } from "./helpers/mcp.js";
import {
	bootPayload,
	seedConnection,
	trashConnection,
	USER,
} from "./helpers/payload.js";

import type { Booted } from "./helpers/payload.js";

describe("mcp endpoint authentication", () => {
	let booted: Booted;
	let full: string;
	let trashed: string;

	beforeAll(async () => {
		booted = await bootPayload();
		full = (await seedConnection(booted.payload, { user: USER })).key;

		const seeded = await seedConnection(booted.payload);

		await trashConnection(booted.payload, seeded.connectionId);
		trashed = seeded.key;
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	it("refuses a request without a key", async () => {
		const { status, body } = await createMcpClient(booted).rpc("tools/list");

		expect(status).toBe(401);
		expect(body.error?.code).toBe(-32001);
	});

	it("answers 401 with a WWW-Authenticate challenge", async () => {
		const response = await mcpPost(booted, {
			body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
		});

		expect(response.status).toBe(401);
		expect(response.headers.get("www-authenticate")).toBe("Bearer");
	});

	it("refuses an unknown key", async () => {
		const { status } = await createMcpClient(booted, "not-a-key").rpc(
			"tools/list",
		);

		expect(status).toBe(401);
	});

	it("refuses a trashed connection", async () => {
		const { status } = await createMcpClient(booted, trashed).rpc("tools/list");

		expect(status).toBe(401);
	});

	it("accepts a valid key", async () => {
		const { status, body } = await createMcpClient(booted, full).rpc(
			"tools/list",
		);

		expect(status).toBe(200);
		expect(body.result?.tools?.length).toBeGreaterThan(0);
	});

	it("ignores an admin session that carries no key", async () => {
		const { token } = await booted.payload.login({
			collection: "users",
			data: USER,
		});

		const viaCookie = await mcpPost(booted, {
			headers: { cookie: `payload-token=${String(token)}` },
			body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
		});
		const viaBearer = await mcpPost(booted, {
			key: String(token),
			body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
		});

		expect(viaCookie.status).toBe(401);
		expect(viaBearer.status).toBe(401);
	});

	it("answers GET and DELETE with 405", async () => {
		for (const method of ["GET", "DELETE"]) {
			const response = await mcpPost(booted, {
				key: full,
				method,
			});

			expect(response.status).toBe(405);
			expect(response.headers.get("allow")).toBe("POST");
		}
	});

	it("answers malformed JSON with a parse error", async () => {
		const response = await mcpPost(booted, {
			key: full,
			rawBody: "{not json",
		});
		const body = (await response.json()) as { error?: { code: number } };

		expect(response.status).toBe(400);
		expect(body.error?.code).toBe(-32700);
	});

	it("answers a POST without a body with an invalid request error", async () => {
		const before = await booted.payload.count({
			collection: "posts",
			overrideAccess: true,
		});

		const response = await mcpPost(booted, { key: full });
		const body = (await response.json()) as { error?: { code: number } };

		expect(response.status).toBe(400);
		expect(body.error?.code).toBe(-32600);
		expect(
			await booted.payload.count({ collection: "posts", overrideAccess: true }),
		).toEqual(before);
	});
});
