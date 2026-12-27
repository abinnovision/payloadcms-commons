import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient } from "./helpers/mcp.js";
import {
	bootPayload,
	createDraft,
	createMedia,
	seedConnection,
} from "./helpers/payload.js";
import { applyChangeSet, proposeChangeSet } from "../../src/changes/index.js";
import { gadgets } from "../fixtures/actions.js";

import type { Booted } from "./helpers/payload.js";
import type {
	McpxChangeOperation,
	McpxChangeSet,
} from "../../src/changes/index.js";
import type { McpxUser } from "../../src/types.js";

/*
 * The default in-memory SQLite adapter, which has no transactions.
 */
describe("change sets on the default adapter", () => {
	let booted: Booted;
	let user: McpxUser;

	beforeAll(async () => {
		booted = await bootPayload({
			key: "mcpx-integration-changes-propose",
			collections: [gadgets],
			plugin: {
				actions: true,
				changes: { onPropose: () => Promise.resolve({ id: "unused" }) },
				collections: {
					posts: { access: { publish: false } },
					tags: true,
					notes: { access: { update: false } },
					media: true,
					gadgets: { access: { publish: false } },
				},
			},
		});
		user = {
			...(await booted.payload.create({
				collection: "users",
				data: { email: "solo@example.com", password: "mcpx-secret" },
				overrideAccess: true,
			})),
			collection: "users",
		};
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	const createTag = (name: string): McpxChangeOperation => ({
		tool: "createDocument",
		summary: `Create ${name}.`,
		args: { collection: "tags", locale: "en", data: { name } },
	});

	const propose = (operations: McpxChangeOperation[]) =>
		proposeChangeSet(booted.payload, {
			user,
			scopes: ["propose"],
			input: { agent: { title: "Test" }, operations },
		});

	it("refuses a multi-op set and applies a single op", async () => {
		expect(await propose([createTag("one"), createTag("two")])).toMatchObject({
			status: "refused",
			problems: [{ reason: "noTransactions" }],
		});

		const one = await propose([createTag("one")]);

		expect(one.status).toBe("valid");
		expect(
			await applyChangeSet(booted.payload, {
				id: "solo-1",
				changeSet: (one as { changeSet: McpxChangeSet }).changeSet,
				user,
			}),
		).toMatchObject({ status: "applied" });
	});

	it("keeps proposals to what the entity config allows", async () => {
		const post = await createDraft<{ id: number }>(booted.payload, "posts", {
			title: "Capped",
		});
		const note = await booted.payload.create({
			collection: "notes",
			data: { title: "Old note" },
			draft: true,
			overrideAccess: true,
		});

		// access.delete defaults to false.
		expect(
			await propose([
				{
					tool: "deleteDocument",
					summary: "Delete the post.",
					args: { collection: "posts", id: post.id },
				},
			]),
		).toMatchObject({ status: "refused", problems: [{ index: 0 }] });

		// access.update: false on notes.
		expect(
			await propose([
				{
					tool: "patchDocument",
					summary: "Retitle the note.",
					args: {
						collection: "notes",
						id: note.id,
						locale: "en",
						patches: [{ op: "replace", path: "/title", value: "New" }],
					},
				},
			]),
		).toMatchObject({ status: "refused", problems: [{ index: 0 }] });

		// media stores files.
		expect(
			await propose([
				{
					tool: "createDocument",
					summary: "Create media.",
					args: { collection: "media", locale: "en", data: { alt: "x" } },
				},
			]),
		).toMatchObject({
			status: "refused",
			problems: [{ index: 0, reason: "invalid" }],
		});

		// publishDocument is no change tool.
		expect(
			await propose([
				{
					tool: "publishDocument",
					summary: "Publish.",
					args: { collection: "posts", id: post.id },
				} as unknown as McpxChangeOperation,
			]),
		).toMatchObject({ status: "refused", problems: [{ index: 0 }] });
	});

	it("refuses a focal point patch and a document action without base at apply", async () => {
		const media = await createMedia(booted.payload, "before");
		const patch = await propose([
			{
				tool: "patchDocument",
				summary: "Retitle the media.",
				args: {
					collection: "media",
					id: media.id,
					locale: "en",
					patches: [{ op: "replace", path: "/alt", value: "after" }],
				},
			},
		]);
		const { changeSet } = patch as { changeSet: McpxChangeSet };
		const [operation] = changeSet.operations;
		const focal = {
			...operation!,
			args: {
				...operation!.args,
				patches: [{ op: "replace", path: "/focalX", value: 10 }],
			},
		};

		expect(
			await applyChangeSet(booted.payload, {
				id: "focal-1",
				changeSet: {
					...changeSet,
					operations: [focal as McpxChangeOperation],
				},
				user,
			}),
		).toMatchObject({ status: "failed", problems: [{ reason: "invalid" }] });
		expect(
			await booted.payload.findByID({
				collection: "media" as never,
				id: media.id,
				locale: "en",
				overrideAccess: true,
			}),
		).toMatchObject({ alt: "before", focalX: 50 });

		const gadget = await booted.payload.create({
			collection: "gadgets" as never,
			data: { title: "Gadget" },
			draft: true,
			overrideAccess: true,
		});
		const action = await propose([
			{
				tool: "runAction",
				summary: "Echo.",
				args: {
					collection: "gadgets",
					id: gadget.id,
					action: "echo",
					args: { note: "hi" },
				},
			},
		]);
		const { changeSet: actionSet } = action as { changeSet: McpxChangeSet };
		const [{ base: _base, ...unpinned }] = actionSet.operations as [
			Extract<McpxChangeOperation, { tool: "runAction" }>,
		];

		expect(_base).toBeDefined();
		expect(
			await applyChangeSet(booted.payload, {
				id: "base-1",
				changeSet: { ...actionSet, operations: [unpinned] },
				user,
			}),
		).toMatchObject({
			status: "failed",
			problems: [
				{ reason: "invalid", message: expect.stringContaining("base") },
			],
		});
	});

	it("returns the action's answer from apply", async () => {
		const gadget = await booted.payload.create({
			collection: "gadgets" as never,
			data: { title: "Answering gadget" },
			draft: true,
			overrideAccess: true,
		});
		const proposed = await propose([
			{
				tool: "runAction",
				summary: "Echo.",
				args: {
					collection: "gadgets",
					id: gadget.id,
					action: "echo",
					args: { note: "hi" },
				},
			},
		]);

		expect(
			await applyChangeSet(booted.payload, {
				id: "answer-1",
				changeSet: (proposed as { changeSet: McpxChangeSet }).changeSet,
				user,
			}),
		).toEqual({
			status: "applied",
			operations: [
				{
					tool: "runAction",
					result: {
						userId: user.id,
						mcpx: true,
						locale: "en",
						data: { note: "hi" },
						routeParams: { id: String(gadget.id), collection: "gadgets" },
					},
				},
			],
		});
	});

	it("says that an action ran when its answer cannot be read", async () => {
		const proposed = await propose([
			{
				tool: "runAction",
				summary: "Stream.",
				args: { collection: "gadgets", action: "stream" },
			},
		]);

		expect(
			await applyChangeSet(booted.payload, {
				id: "stream-1",
				changeSet: (proposed as { changeSet: McpxChangeSet }).changeSet,
				user,
			}),
		).toEqual({
			status: "failed",
			problems: [
				{
					index: 0,
					reason: "internal",
					message: "The action ran, but its response is not JSON.",
				},
			],
		});
	});

	it("fails a create whose hook throws, and leaves the document", async () => {
		const proposed = await propose([
			{
				tool: "createDocument",
				summary: "Create a gadget.",
				args: {
					collection: "gadgets",
					locale: "en",
					data: { title: "Explode" },
				},
			},
		]);

		expect(
			await applyChangeSet(booted.payload, {
				id: "explode-1",
				changeSet: (proposed as { changeSet: McpxChangeSet }).changeSet,
				user,
			}),
		).toMatchObject({ status: "failed", problems: [{ reason: "internal" }] });
		expect(
			(
				await booted.payload.find({
					collection: "gadgets" as never,
					where: { title: { equals: "Explode" } },
					draft: true,
					overrideAccess: true,
				})
			).totalDocs,
		).toBe(1);
	});

	it("hides proposeChanges from a connection with write but not propose", async () => {
		const writer = await seedConnection(booted.payload, { scopes: "write" });
		const proposer = await seedConnection(booted.payload, {
			scopes: "read propose",
		});

		expect(await createMcpClient(booted, writer.key).names()).not.toContain(
			"proposeChanges",
		);
		expect(await createMcpClient(booted, proposer.key).names()).toContain(
			"proposeChanges",
		);
	});
});
