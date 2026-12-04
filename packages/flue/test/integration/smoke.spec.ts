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

	it("lists only the tools the agent's capabilities allow", async () => {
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
