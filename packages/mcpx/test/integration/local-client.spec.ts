import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bootPayload, USER } from "./helpers/payload.js";
import { createMcpxClient } from "../../src/local.js";

import type { Booted } from "./helpers/payload.js";
import type { McpxUser } from "../../src/types.js";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const CACHE_KEY = "mcpx-integration-local-client";

describe("createMcpxClient", () => {
	let booted: Booted;
	let user: McpxUser;
	let client: Client;

	const call = async (
		name: string,
		args: Record<string, unknown>,
	): Promise<CallToolResult> =>
		(await client.callTool({ name, arguments: args })) as CallToolResult;

	const textOf = (result: CallToolResult): string => {
		const [first] = result.content;

		return first?.type === "text" ? first.text : "";
	};

	const names = async (): Promise<string[]> =>
		(await client.listTools()).tools.map((tool) => tool.name);

	beforeAll(async () => {
		booted = await bootPayload({
			key: CACHE_KEY,
			plugin: {
				collections: {
					pages: { access: { publish: false } },
					posts: { access: { publish: false } },
					tags: { access: { update: false, delete: true } },
				},
			},
		});

		const created = await booted.payload.create({
			collection: "users",
			data: USER,
			overrideAccess: true,
		});

		user = { ...created, collection: "users" };
		client = await createMcpxClient(booted.payload, {
			user,
			scopes: ["publish", "reports"],
		});
	});

	afterAll(async () => {
		await client.close();
		await booted.payload.destroy();
	});

	it("lists only the tools the scopes allow", async () => {
		const listed = await names();

		expect(listed).toEqual(
			expect.arrayContaining(["getDocument", "patchDocument", "echo"]),
		);
		expect(listed).not.toContain("deleteDocument");
	});

	it("ignores a capability the config does not expose", async () => {
		// The config turns off publish on posts and write on tags, and does not expose notes.
		expect(await names()).not.toContain("publishDocument");

		const created = await call("createDocument", {
			collection: "tags",
			locale: "en",
			data: { name: "Nope" },
		});

		expect(created.isError).toBe(true);

		const notes = await call("findDocuments", { collection: "notes" });

		expect(notes.isError).toBe(true);
	});

	it("deletes where the scopes grant it", async () => {
		const tag = await booted.payload.create({
			collection: "tags",
			data: { name: "Local delete" },
			overrideAccess: true,
		});
		const deleter = await createMcpxClient(booted.payload, {
			user,
			scopes: ["read", "delete"],
		});

		try {
			const result = (await deleter.callTool({
				name: "deleteDocument",
				arguments: { collection: "tags", id: tag.id },
			})) as CallToolResult;

			expect(result.isError).toBeFalsy();
			expect(
				await booted.payload.count({
					collection: "tags",
					where: { id: { equals: tag.id } },
					overrideAccess: true,
				}),
			).toEqual({ totalDocs: 0 });
		} finally {
			await deleter.close();
		}
	});

	it("refuses a scope list without a known scope", async () => {
		await expect(
			createMcpxClient(booted.payload, { user, scopes: ["typo"] }),
		).rejects.toThrow(/no scope this server knows/);
		await expect(
			createMcpxClient(booted.payload, { user, scopes: [] }),
		).rejects.toThrow(/no scope this server knows/);

		const typo = await createMcpxClient(booted.payload, {
			user,
			scopes: ["read", "typo"],
		});

		try {
			expect((await typo.listTools()).tools.map((tool) => tool.name)).toContain(
				"getDocument",
			);
		} finally {
			await typo.close();
		}
	});

	it("acts as the user without a key", async () => {
		const result = await call("echo", { message: "hi" });

		expect(JSON.parse(textOf(result))).toEqual({
			message: "hi",
			userId: user.id,
		});
	});

	it("reads a document", async () => {
		const post = await booted.payload.create({
			collection: "posts",
			locale: "en",
			data: { title: "Readable" },
			overrideAccess: true,
		});
		const result = await call("getDocument", {
			collection: "posts",
			id: post.id,
			locale: "en",
		});

		expect(result.isError).not.toBe(true);
		expect(textOf(result)).toContain("Readable");
	});

	it("saves a patch as a draft and leaves the published version", async () => {
		const post = await booted.payload.create({
			collection: "posts",
			locale: "en",
			data: { title: "Published", _status: "published" },
			overrideAccess: true,
		});
		const result = await call("patchDocument", {
			collection: "posts",
			id: post.id,
			locale: "en",
			patches: [{ op: "replace", path: "/title", value: "Drafted" }],
		});

		expect(result.isError).not.toBe(true);

		const read = (draft: boolean) =>
			booted.payload.findByID({
				collection: "posts",
				id: post.id,
				locale: "en",
				draft,
				overrideAccess: true,
			});

		expect((await read(true))["title"]).toBe("Drafted");
		expect((await read(false))["title"]).toBe("Published");
	});

	it("rejects an unknown argument by name", async () => {
		const result = await call("echo", { message: "hi", mesage: "typo" });

		expect(result.isError).toBe(true);
		expect(textOf(result)).toMatch(/mesage/);
	});

	it("limits the client to the slugs its allowlist names", async () => {
		const limited = await createMcpxClient(booted.payload, {
			user,
			scopes: ["write"],
			allow: { collections: ["posts"] },
		});
		const find = async (collection: string) =>
			(
				(await limited.callTool({
					name: "findDocuments",
					arguments: { collection },
				})) as CallToolResult
			).isError;

		try {
			expect(await find("posts")).toBeFalsy();
			expect(await find("pages")).toBe(true);
		} finally {
			await limited.close();
		}
	});

	it("refuses an allowlist that names an unexposed slug", async () => {
		await expect(
			createMcpxClient(booted.payload, {
				user,
				scopes: ["read"],
				allow: { collections: ["notes"] },
			}),
		).rejects.toThrow(/does not expose/);
	});

	it("refuses a user outside the user collection", async () => {
		await expect(
			createMcpxClient(booted.payload, {
				user: { id: 1, collection: "posts" },
				scopes: ["read"],
			}),
		).rejects.toThrow(/"users" collection/);
	});
});
