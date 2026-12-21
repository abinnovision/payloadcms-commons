import * as payloadModule from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { collectionEnumOf, createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";
import { defineMcpxTool, hasScope } from "../../src/index.js";
import { createMcpxClient } from "../../src/local.js";
import { echoTool, reachAccess } from "../fixtures/config.js";

import type { Booted } from "./helpers/payload.js";
import type { McpxUser } from "../../src/types.js";
import type { Payload, PayloadRequest, RequestContext } from "payload";

const TAGS_READER = "tags-reader@custom-tools.test";

// The tags reader reads tags alone.
const reach = reachAccess({ [TAGS_READER]: { tags: ["read"] } });

const empty = () => ({ content: [] });

/**
 * Bound to reading tags; its enum is narrowed to what the key may read.
 */
const whichCollectionTool = defineMcpxTool({
	name: "whichCollection",
	description: "Echoes back one of the collections this key may read.",
	collection: "tags",
	requires: "read",
	inputSchema: (env) => ({
		collection: z.enum(env.collections.readable as [string, ...string[]]),
	}),
	handler: ({ args }) => ({
		content: [{ type: "text", text: JSON.stringify(args) }],
	}),
});

const touchPageTool = defineMcpxTool({
	name: "touchPage",
	description: "Bound to updating pages.",
	collection: "pages",
	requires: "update",
	handler: empty,
});

const siteReportTool = defineMcpxTool({
	name: "siteReport",
	description: "Needs the reports app scope.",
	access: ({ req }) => hasScope(req, "reports"),
	handler: empty,
});

// Each major exports one of the two factories, with its own signature.
const factories = payloadModule as unknown as {
	createLocalReq: (
		options: { user: PayloadRequest["user"]; context: RequestContext },
		payload: Payload,
	) => Promise<PayloadRequest>;
	createPayloadRequest: (args: {
		payload: Payload;
		user: PayloadRequest["user"];
		context: RequestContext;
	}) => Promise<PayloadRequest>;
};

/**
 * Reads tags on a fresh request that carries the MCP request's context.
 */
const freshReadTool = defineMcpxTool({
	name: "freshRead",
	description: "Reads tags on a fresh request.",
	access: () => true,
	handler: async ({ req }) => {
		const { payload, user, context } = req;
		const fresh =
			"createLocalReq" in payloadModule
				? await factories.createLocalReq({ user, context }, payload)
				: await factories.createPayloadRequest({ payload, user, context });
		const allowed = await payload
			.find({ collection: "tags", overrideAccess: false, req: fresh })
			.then(
				() => true,
				() => false,
			);

		return { content: [{ type: "text", text: String(allowed) }] };
	},
});

describe("custom tools", () => {
	let booted: Booted;
	let seeded: Awaited<ReturnType<typeof seedConnection>>;
	let tagsOnly: string;

	beforeAll(async () => {
		booted = await bootPayload({
			key: "mcpx-integration-custom-tools",
			plugin: {
				collections: {
					pages: { access: { ...reach("pages"), publish: false } },
					posts: { access: { ...reach("posts"), publish: false } },
					tags: { access: { update: false } },
				},
				scopes: { reports: { label: "Run site reports" } },
				tools: [
					echoTool,
					whichCollectionTool,
					touchPageTool,
					siteReportTool,
					freshReadTool,
				],
			},
		});
		seeded = await seedConnection(booted.payload);
		tagsOnly = (await seedConnection(booted.payload, { scopes: "read" })).key;
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	it("registers a standalone tool only where its access allows", async () => {
		const without = (await seedConnection(booted.payload, { scopes: "write" }))
			.key;

		expect(await createMcpClient(booted, seeded.key).names()).toContain("echo");
		expect(await createMcpClient(booted, without).names()).not.toContain(
			"echo",
		);
	});

	it("hides a bound tool from a key its operation is denied to", async () => {
		const full = await createMcpClient(booted, seeded.key).names();
		const reader = await createMcpClient(booted, tagsOnly).names();

		expect(full).toEqual(
			expect.arrayContaining(["whichCollection", "touchPage"]),
		);
		expect(reader).toContain("whichCollection");
		expect(reader).not.toContain("touchPage");
	});

	it("hides a standalone tool without its app scope", async () => {
		const found = await booted.payload.findByID({
			collection: "users",
			id: seeded.userId,
			overrideAccess: true,
		});
		const user: McpxUser = { ...found, collection: "users" };
		const namesFor = async (scopes: string[]): Promise<string[]> => {
			const client = await createMcpxClient(booted.payload, { user, scopes });
			const { tools } = await client.listTools();

			await client.close();

			return tools.map((tool) => tool.name);
		};

		expect(await namesFor(["read", "reports"])).toContain("siteReport");
		expect(await namesFor(["read"])).not.toContain("siteReport");
	});

	it("keeps the scope cap on a fresh request that carries the context", async () => {
		const found = await booted.payload.findByID({
			collection: "users",
			id: seeded.userId,
			overrideAccess: true,
		});
		const user: McpxUser = { ...found, collection: "users" };
		const freshRead = async (scopes: string[]): Promise<unknown> => {
			const client = await createMcpxClient(booted.payload, { user, scopes });

			try {
				return await client.callTool({ name: "freshRead", arguments: {} });
			} finally {
				await client.close();
			}
		};

		expect(await freshRead(["reports"])).toMatchObject({
			content: [{ text: "false" }],
		});
		expect(await freshRead(["read"])).toMatchObject({
			content: [{ text: "true" }],
		});
	});

	it("hands the handler the acting user and the connection principal", async () => {
		const result = await createMcpClient(booted, seeded.key).call("echo", {
			message: "hi",
		});

		expect(result.isError).toBe(false);
		expect(result.data["message"]).toBe("hi");
		expect(result.data["userId"]).toBe(seeded.userId);
		expect(result.data["principal"]).toBe(
			`connection:${String(seeded.connectionId)}`,
		);
	});

	it("narrows a scope-built enum to what the key may read", async () => {
		const tagsReader = (
			await seedConnection(booted.payload, {
				scopes: "read",
				user: { email: TAGS_READER },
			})
		).key;
		const full = await createMcpClient(booted, seeded.key).list();
		const narrowed = await createMcpClient(booted, tagsReader).list();

		expect(
			collectionEnumOf(full.find((tool) => tool.name === "whichCollection")),
		).toEqual(["pages", "posts", "tags"]);
		expect(
			collectionEnumOf(
				narrowed.find((tool) => tool.name === "whichCollection"),
			),
		).toEqual(["tags"]);
	});

	it("rejects an unknown argument by name", async () => {
		const result = await createMcpClient(booted, seeded.key).call("echo", {
			message: "hi",
			mesage: "typo",
		});

		expect(result.rpcError?.message ?? result.text).toMatch(/mesage/);
	});
});
