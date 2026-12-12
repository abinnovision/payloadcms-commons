import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";
import { defineMcpxTool } from "../../src/index.js";
import { verifiedUsers } from "../fixtures/security.js";

import type { Booted } from "./helpers/payload.js";

const userFieldsTool = defineMcpxTool({
	name: "userFields",
	description: "Lists the fields of the user the request acts as.",
	access: () => true,
	handler: ({ req }) => ({
		content: [
			{ type: "text", text: JSON.stringify(Object.keys(req.user ?? {})) },
		],
	}),
});

describe("default key resolution against the user's state", () => {
	const CACHE_KEY = "mcpx-integration-auth-states";
	let booted: Booted;

	beforeAll(async () => {
		booted = await bootPayload({
			key: CACHE_KEY,
			users: verifiedUsers,
			plugin: { tools: [userFieldsTool] },
		});
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	const seedUser = (verified: boolean) =>
		seedConnection(booted.payload, { user: { _verified: verified } });

	it("accepts a key whose user is verified and unlocked", async () => {
		const { key } = await seedUser(true);

		expect((await createMcpClient(booted, key).rpc("tools/list")).status).toBe(
			200,
		);
	});

	it("refuses a key whose user was deleted", async () => {
		const { userId, connectionId, key } = await seedUser(true);

		/*
		 * Deleting the user through Payload removes its connection first. A
		 * store without referential integrity can still leave the connection
		 * behind, which is the state reproduced here.
		 */
		const client = (
			booted.payload.db as unknown as {
				client: { execute: (statement: string | object) => Promise<unknown> };
			}
		).client;

		await client.execute("PRAGMA foreign_keys = OFF");
		await client.execute({
			sql: "DELETE FROM users WHERE id = ?",
			args: [userId],
		});
		await client.execute("PRAGMA foreign_keys = ON");

		expect(
			await booted.payload.findByID({
				collection: "users",
				id: userId,
				disableErrors: true,
				overrideAccess: true,
			}),
		).toBeNull();

		const { status, body } = await createMcpClient(booted, key).rpc(
			"tools/list",
		);

		expect(status).toBe(401);
		expect(body.error?.code).toBe(-32001);

		// SQLite reuses the deleted id, whose slot the orphan would still hold.
		await client.execute({
			sql: "DELETE FROM mcpx_connections WHERE id = ?",
			args: [connectionId],
		});
	});

	it("refuses a key whose user is not verified", async () => {
		const { key } = await seedUser(false);

		const { status, body } = await createMcpClient(booted, key).rpc(
			"tools/list",
		);

		expect(status).toBe(401);
		expect(body.error?.code).toBe(-32001);
	});

	it("refuses a key whose user is locked out", async () => {
		const { userId, key } = await seedUser(true);

		// `lockUntil` denies update access to every caller, so the row is set directly.
		await booted.payload.db.updateOne({
			collection: "users",
			id: userId,
			data: {
				lockUntil: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
				loginAttempts: 5,
			},
		});

		const stored = await booted.payload.findByID({
			collection: "users",
			id: userId,
			showHiddenFields: true,
			overrideAccess: true,
		});

		expect(Date.parse(String(stored["lockUntil"]))).toBeGreaterThan(Date.now());

		const { status, body } = await createMcpClient(booted, key).rpc(
			"tools/list",
		);

		expect(status).toBe(401);
		expect(body.error?.code).toBe(-32001);
	});

	it("hands tools a user without its hidden auth fields", async () => {
		const { userId, key } = await seedUser(true);

		// An expired lock, so the row carries a `lockUntil` that admits the user.
		await booted.payload.db.updateOne({
			collection: "users",
			id: userId,
			data: {
				lockUntil: new Date(Date.now() - 60 * 1000).toISOString(),
				loginAttempts: 5,
			},
		});

		const result = await createMcpClient(booted, key).call("userFields");
		const fields = JSON.parse(result.text ?? "[]") as string[];

		expect(result.isError).toBe(false);
		expect(fields).toContain("email");
		expect(fields).not.toContain("hash");
		expect(fields).not.toContain("salt");
		expect(fields).not.toContain("lockUntil");
		expect(fields).not.toContain("loginAttempts");
		expect(fields).not.toContain("_verificationToken");
	});
});
