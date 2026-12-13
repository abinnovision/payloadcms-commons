import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	bootPayload,
	liveToken,
	mcpRpc,
	seed,
	shutdown,
} from "./helpers/payload.js";
import { EDITOR, RESTRICTED } from "../fixtures/config.js";

import type { Booted, Seeded } from "./helpers/payload.js";

interface ToolResult {
	content?: { type: string; text: string }[];
}

/*
 * mcpx and flue on one Payload instance: an agent token authenticates at
 * mcpx and acts within its agent's grant.
 */
describe("an agent token at mcpx", () => {
	let booted: Booted;
	let seeded: Seeded;

	const toolNames = async (key: string): Promise<string[]> => {
		const { body } = await mcpRpc(booted, key, "tools/list");
		const result = body["result"] as { tools: { name: string }[] };

		return result.tools.map((tool) => tool.name);
	};

	const callTool = async (
		key: string,
		name: string,
		args: Record<string, unknown>,
	): Promise<Record<string, unknown>> => {
		const { body } = await mcpRpc(booted, key, "tools/call", {
			name,
			arguments: args,
		});
		const text = (body["result"] as ToolResult).content?.[0]?.text ?? "{}";

		return JSON.parse(text) as Record<string, unknown>;
	};

	beforeAll(async () => {
		booted = await bootPayload("flue-smoke");
		seeded = await seed(booted.payload);
	});

	afterAll(async () => {
		await shutdown(booted);
	});

	it("lists only the tools the agent's scopes allow", async () => {
		const editor = await liveToken(booted, seeded.first.id, 1, EDITOR.slug);
		const restricted = await liveToken(
			booted,
			seeded.first.id,
			2,
			RESTRICTED.slug,
		);

		expect(await toolNames(editor)).toEqual([
			"listCapabilities",
			"describeSchema",
			"findDocuments",
			"getDocument",
			"findVersions",
			"patchDocument",
			"createDocument",
			"duplicateDocument",
			"validateDocument",
			"deleteDocument",
		]);
		expect(await toolNames(restricted)).toEqual([
			"listCapabilities",
			"describeSchema",
			"findDocuments",
			"getDocument",
			"findVersions",
		]);
	});

	it("keeps each agent to its allowlist", async () => {
		const editor = await liveToken(booted, seeded.first.id, 4, EDITOR.slug);
		const restricted = await liveToken(
			booted,
			seeded.first.id,
			5,
			RESTRICTED.slug,
		);
		const reach = async (key: string) => {
			const { body } = await mcpRpc(booted, key, "tools/call", {
				name: "listCapabilities",
				arguments: {},
			});
			const text = (body["result"] as ToolResult).content?.[0]?.text ?? "{}";
			const { collections, globals = [] } = JSON.parse(text) as Partial<
				Record<"collections" | "globals", { slug: string; write: boolean }[]>
			>;

			return [...(collections ?? []), ...globals].map(({ slug, write }) => ({
				slug,
				write,
			}));
		};

		const failed = async (
			key: string,
			name: string,
			args: Record<string, unknown>,
		) => {
			const { body } = await mcpRpc(booted, key, "tools/call", {
				name,
				arguments: args,
			});

			return (
				body["error"] !== undefined ||
				(body["result"] as { isError?: boolean }).isError === true
			);
		};

		expect(await reach(restricted)).toEqual([{ slug: "pages", write: false }]);
		expect(
			await failed(restricted, "findDocuments", { collection: "posts" }),
		).toBe(true);
		expect(
			await failed(restricted, "getDocument", { global: "settings" }),
		).toBe(true);
		expect(
			await failed(restricted, "createDocument", {
				collection: "pages",
				data: { title: "Nope" },
			}),
		).toBe(true);

		expect(await reach(editor)).toEqual([
			{ slug: "pages", write: true },
			{ slug: "posts", write: true },
		]);
		expect(
			await failed(editor, "createDocument", {
				collection: "notes",
				data: { title: "Nope" },
			}),
		).toBe(true);
		expect(
			await booted.payload.count({ collection: "notes", overrideAccess: true }),
		).toEqual({ totalDocs: 0 });
	});

	it("deletes without approval", async () => {
		const apiKey = await liveToken(booted, seeded.first.id, 3);
		const post = await booted.payload.create({
			collection: "posts",
			data: { title: "Obsolete" },
			overrideAccess: true,
		});

		expect(
			await callTool(apiKey, "deleteDocument", {
				collection: "posts",
				id: post.id,
			}),
		).toEqual({ collection: "posts", id: post.id, movedToTrash: true });

		const trashed = await booted.payload.findByID({
			collection: "posts",
			id: post.id,
			trash: true,
			overrideAccess: true,
		});

		expect(trashed["deletedAt"]).toEqual(expect.any(String));
	});
});
