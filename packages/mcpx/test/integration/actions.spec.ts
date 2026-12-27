import { payloadMajor } from "@internal/test-utils/payload-major";
import { sqliteAdapter } from "@payloadcms/db-sqlite";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient, responseText } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";
import { createMcpxClient } from "../../src/local.js";
import {
	bulletin,
	echoCalls,
	gadgets,
	NO_ACTIONS_EMAIL,
} from "../fixtures/actions.js";

import type { McpClient } from "./helpers/mcp.js";
import type { Booted } from "./helpers/payload.js";
import type { McpxPluginOptions } from "../../src/index.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/*
 * A file database with transactions, so the transaction a call owns is real
 * and a leaked `transactionID` would show. A libsql transaction on `:memory:`
 * opens a second, empty database.
 */
const DB_FILE = join(
	tmpdir(),
	`mcpx-actions-${String(process.pid)}-v${String(payloadMajor())}.db`,
);

const removeDbFiles = async (): Promise<void> => {
	for (const suffix of ["", "-wal", "-shm", "-journal"]) {
		await rm(`${DB_FILE}${suffix}`, { force: true });
	}
};

const pluginOptions: Partial<McpxPluginOptions> = {
	actions: true,
	// Delete is on so the bulk delete action, which Payload 4 checks, may run.
	collections: {
		gadgets: { access: { publish: false, delete: true } },
		tags: true,
	},
	globals: { bulletin: true },
};

describe("endpoint actions", () => {
	let booted: Booted;
	let mcp: McpClient;
	let userId: number | string;
	let connectionId: number | string;

	beforeAll(async () => {
		await removeDbFiles();

		booted = await bootPayload({
			key: "mcpx-integration-actions",
			db: sqliteAdapter({
				client: { url: `file:${DB_FILE}` },
				transactionOptions: {},
			}),
			collections: [gadgets],
			globals: [bulletin],
			plugin: pluginOptions,
		});

		const seeded = await seedConnection(booted.payload);

		({ userId, connectionId } = seeded);
		mcp = createMcpClient(booted, seeded.key);
	});

	afterAll(async () => {
		await booted.payload.destroy();
		await removeDbFiles();
	});

	const createGadget = async (
		data: Record<string, unknown> = {},
	): Promise<number | string> =>
		(
			await booted.payload.create({
				collection: "gadgets" as never,
				data: { title: "Gadget", _status: "published", ...data },
				overrideAccess: true,
			})
		).id;

	const readGadget = async (
		id: number | string,
		draft: boolean,
	): Promise<{ title?: string } | null> =>
		(await booted.payload.findByID({
			collection: "gadgets" as never,
			id,
			draft,
			depth: 0,
			overrideAccess: true,
			disableErrors: true,
		})) as { title?: string } | null;

	const echo = (id: number | string, args: Record<string, unknown>) =>
		mcp.call("runAction", {
			collection: "gadgets",
			action: "echo",
			id,
			args,
		});

	describe("identity", () => {
		it("runs the handler as the key's user under the connection principal", async () => {
			const id = await createGadget();

			const result = await echo(id, { note: "hi" });

			expect(result.isError).toBe(false);
			expect(result.data).toEqual({
				userId,
				principal: `connection:${String(connectionId)}`,
				mcpx: true,
				locale: "en",
				data: { note: "hi" },
				routeParams: { id: String(id), collection: "gadgets" },
			});
		});

		it("runs the handler as the user of an in-process client", async () => {
			const id = await createGadget();
			const user = await booted.payload.findByID({
				collection: "users",
				id: userId,
				overrideAccess: true,
			});
			const client = await createMcpxClient(booted.payload, {
				user: { ...user, collection: "users" },
				scopes: ["write"],
			});

			try {
				const result = (await client.callTool({
					name: "runAction",
					arguments: {
						collection: "gadgets",
						action: "echo",
						id,
						args: { note: "local" },
					},
				})) as CallToolResult;
				const [first] = result.content;

				expect(result.isError).toBeFalsy();
				expect(
					JSON.parse(first?.type === "text" ? first.text : "{}"),
				).toMatchObject({ userId, mcpx: true, data: { note: "local" } });
			} finally {
				await client.close();
			}
		});
	});

	describe("scope gating", () => {
		it("keeps a write action out of reach of a read connection", async () => {
			const id = await createGadget();
			const reader = createMcpClient(
				booted,
				(await seedConnection(booted.payload, { scopes: "read" })).key,
			);
			const before = echoCalls.count;

			const result = await reader.call("runAction", {
				collection: "gadgets",
				action: "echo",
				id,
				args: { note: "hi" },
			});

			expect(responseText(result)).toMatch(/Input validation error/);
			expect(echoCalls.count).toBe(before);
		});

		it("narrows the action enum of a read connection to read actions", async () => {
			const reader = createMcpClient(
				booted,
				(await seedConnection(booted.payload, { scopes: "read" })).key,
			);
			const tool = (await reader.list()).find(
				(candidate) => candidate.name === "runAction",
			);
			const properties = tool?.inputSchema["properties"] as
				Record<string, { enum?: string[] }> | undefined;

			expect(properties?.["action"]?.enum).toEqual(["search"]);
		});

		it("lets a read connection run a read action", async () => {
			const reader = createMcpClient(
				booted,
				(await seedConnection(booted.payload, { scopes: "read" })).key,
			);

			const result = await reader.call("runAction", {
				global: "bulletin",
				action: "search",
				args: { term: "lamp" },
			});

			expect(result.isError).toBe(false);
		});

		it("does not register runAction where no action is reachable", async () => {
			const refused = createMcpClient(
				booted,
				(
					await seedConnection(booted.payload, {
						scopes: "read",
						user: { email: NO_ACTIONS_EMAIL },
					})
				).key,
			);

			expect(await refused.names()).not.toContain("runAction");
		});
	});

	it("answers Not found for a document the user cannot read", async () => {
		const id = await createGadget({ hidden: true });

		const result = await echo(id, { note: "hi" });

		expect(result.isError).toBe(true);
		expect(result.data["error"]).toMatch(/not found/i);
	});

	describe("argument validation", () => {
		it("refuses a missing required field without calling the handler", async () => {
			const id = await createGadget();
			const before = echoCalls.count;

			const result = await echo(id, {});

			expect(result.isError).toBe(true);
			expect(result.data["problems"]).toEqual([
				expect.stringMatching(/^\/note: /),
			]);
			expect(echoCalls.count).toBe(before);
		});

		it("refuses a select value outside its options without calling the handler", async () => {
			const id = await createGadget();
			const before = echoCalls.count;

			const result = await echo(id, { note: "hi", size: "huge" });

			expect(result.isError).toBe(true);
			expect(result.data["problems"]).toEqual([
				expect.stringMatching(/^\/size: /),
			]);
			expect(echoCalls.count).toBe(before);
		});
	});

	it("runs the handler in the requested locale", async () => {
		const id = await createGadget();

		const result = await mcp.call("runAction", {
			collection: "gadgets",
			action: "echo",
			id,
			locale: "de",
			args: { note: "hallo" },
		});

		expect(result.data["locale"]).toBe("de");
	});

	it("passes GET arguments as the query", async () => {
		const result = await mcp.call("runAction", {
			global: "bulletin",
			action: "search",
			args: { term: "lamp", limit: 3 },
		});

		expect(result.data).toEqual({
			query: { term: "lamp", limit: 3 },
			term: "lamp",
		});
	});

	it("writes a global", async () => {
		const result = await mcp.call("runAction", {
			global: "bulletin",
			action: "post",
			args: { message: "Hello" },
		});

		expect(result.data).toEqual({ message: "Hello" });
		expect(
			(
				(await booted.payload.findGlobal({
					slug: "bulletin" as never,
					overrideAccess: true,
				})) as unknown as { message?: string }
			).message,
		).toBe("Hello");
	});

	describe("draft guard", () => {
		const write = (id: number | string, mode: string) =>
			mcp.call("runAction", {
				collection: "gadgets",
				action: "write",
				id,
				args: { mode },
			});

		it("saves a write as a draft and keeps the published version", async () => {
			const id = await createGadget({ title: "Live" });

			const result = await write(id, "draft");

			expect(result.isError).toBe(false);
			expect((await readGadget(id, true))?.title).toBe("Written by draft");
			expect((await readGadget(id, false))?.title).toBe("Live");
		});

		/*
		 * On a collection the guard corrects rather than refuses: the publish is
		 * rewritten into a draft save, so nothing goes live.
		 */
		it("saves a publish as a draft and keeps the published version", async () => {
			const id = await createGadget({ title: "Live" });

			const result = await write(id, "publish");

			expect(result.isError).toBe(false);
			expect((await readGadget(id, true))?.title).toBe("Published");
			expect((await readGadget(id, false))?.title).toBe("Live");
		});

		it("fails a bulk update with where", async () => {
			const id = await createGadget({ title: "Live" });

			const result = await write(id, "bulkUpdate");

			expect(result.isError).toBe(true);
			expect((await readGadget(id, true))?.title).toBe("Live");
		});

		it("runs a bulk delete with where unguarded", async () => {
			const id = await createGadget();

			const result = await write(id, "bulkDelete");

			expect(result.isError).toBe(false);
			expect(await readGadget(id, true)).toBeNull();
		});
	});

	/*
	 * A data loader shared with the MCP request would leave the action's
	 * transaction on it, so the patch would not own one and nothing would roll
	 * back.
	 */
	describe("in one batch", () => {
		it("rolls back a later write tool after an action populated at depth 1", async () => {
			const tag = await booted.payload.create({
				collection: "tags",
				data: { name: "Desk" },
				overrideAccess: true,
			});
			const id = await createGadget({ tag: tag.id });
			const other = await createGadget({ title: "Before" });

			const results = await mcp.batch([
				{
					name: "runAction",
					args: { collection: "gadgets", action: "retitle", id },
				},
				{
					name: "patchDocument",
					args: {
						collection: "gadgets",
						id: other,
						locale: "en",
						patches: [{ op: "replace", path: "/title", value: "Explode" }],
					},
				},
			]);

			expect(results.map((result) => result.isError)).toEqual([false, true]);
			expect((await readGadget(id, true))?.title).toBe("Tagged Desk");
			expect((await readGadget(other, true))?.title).toBe("Before");
		});
	});

	describe("errors", () => {
		const run = (action: string) =>
			mcp.call("runAction", { collection: "gadgets", action });

		it("keeps the message of a public error", async () => {
			const result = await run("teapot");

			expect(result.data).toEqual({
				code: "invalid",
				error: "I am a teapot.",
				status: 418,
			});
		});

		it("reports a plain error as an internal error", async () => {
			const result = await run("crash");

			expect(result.data).toEqual({
				code: "internal",
				error: "Internal error",
			});
		});

		it("refuses a server-sent events response", async () => {
			const result = await run("stream");

			expect(result.data).toEqual({
				code: "internal",
				error: "The action ran, but its response is not JSON.",
				status: 200,
			});
		});

		it("refuses a plain text response", async () => {
			const result = await run("plain");

			expect(result.data["error"]).toBe(
				"The action ran, but its response is not JSON.",
			);
		});

		it("reports a handler reading form data as an internal error", async () => {
			const result = await run("form");

			expect(result.data).toEqual({
				code: "internal",
				error: "Internal error",
			});
		});
	});

	describe("discovery", () => {
		it("lists the reachable actions of an entity", async () => {
			const result = await mcp.call("listCapabilities");
			const entry = (
				result.data["collections"] as { slug: string; actions?: unknown }[]
			).find((candidate) => candidate.slug === "gadgets");

			expect(entry?.actions).toContainEqual({
				name: "echo",
				scope: "document",
				method: "post",
				requires: "update",
				description: "Echoes what the handler sees.",
			});
			expect(
				(result.data["globals"] as { slug: string; actions?: unknown }[]).find(
					(candidate) => candidate.slug === "bulletin",
				)?.actions,
			).toContainEqual(
				expect.objectContaining({
					name: "search",
					scope: "global",
					requires: "read",
				}),
			);
		});

		it("describes the arguments of an action", async () => {
			const result = await mcp.call("describeSchema", {
				collection: "gadgets",
				action: "echo",
			});

			expect(result.data).toMatchObject({
				collection: "gadgets",
				action: "echo",
				scope: "document",
				fields: [
					expect.objectContaining({
						path: "/note",
						type: "text",
						required: true,
					}),
					expect.objectContaining({
						path: "/size",
						type: "select",
					}),
				],
			});
		});
	});
});
