import { payloadMajor } from "@internal/test-utils/payload-major";
import { sqliteAdapter } from "@payloadcms/db-sqlite";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APIError, ValidationError } from "payload";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createMcpClient } from "./helpers/mcp.js";
import {
	bootPayload,
	createDraft,
	readDraft,
	seedConnection,
	trashConnection,
} from "./helpers/payload.js";
import {
	applyChangeSet,
	parseChangeSet,
	describeChangeSet,
	proposeChangeSet,
} from "../../src/changes/index.js";
import { MCPX_CONNECTIONS_SLUG } from "../../src/index.js";
import { createMcpxClient } from "../../src/local.js";

import type { Booted } from "./helpers/payload.js";
import type { McpxChangeSet, McpxOnPropose } from "../../src/changes/index.js";
import type { McpxUser } from "../../src/types.js";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/*
 * A file database with transactions: a multi-op change set applies in one
 * transaction, which a libsql `:memory:` database cannot run.
 */
const DB_FILE = join(
	tmpdir(),
	`mcpx-changes-${String(process.pid)}-v${String(payloadMajor())}.db`,
);

const removeDbFiles = async (): Promise<void> => {
	for (const suffix of ["", "-wal", "-shm", "-journal"]) {
		await rm(`${DB_FILE}${suffix}`, { force: true });
	}
};

interface Post {
	id: number | string;
	title: string;
	tags?: (number | string)[] | null;
	updatedAt: string;
	_status?: string;
}

// The stored sets of the plugin-wide sink and of the agent's own sink.
const pluginSets: McpxChangeSet[] = [];
const clientSets: McpxChangeSet[] = [];

const pluginSink: McpxOnPropose = (changeSet) => {
	pluginSets.push(changeSet);

	return Promise.resolve({ id: `plugin-${String(pluginSets.length)}` });
};

const clientSink: McpxOnPropose = (changeSet) => {
	clientSets.push(changeSet);

	return Promise.resolve({ id: `review-${String(clientSets.length)}` });
};

const textOf = (result: CallToolResult): string => {
	const [first] = result.content;

	return first?.type === "text" ? first.text : "";
};

const dataOf = (result: CallToolResult): Record<string, unknown> =>
	JSON.parse(textOf(result)) as Record<string, unknown>;

/*
 * The example from the docs: an email says the Spring launch post needs a
 * new tag "press", and its title has a typo.
 */
const exampleCall = (postId: number | string) => ({
	title: "Tag the Spring launch post as press and fix its title",
	rationale:
		"The editor wrote that the post was picked up by the press and the title has a typo.",
	source: {
		kind: "email",
		ref: "<a1b2@mail.example.com>",
		label: "Re: Spring launch",
	},
	operations: [
		{
			tool: "createDocument",
			summary: "Create the tag press.",
			args: { collection: "tags", locale: "en", data: { name: "press" } },
		},
		{
			tool: "patchDocument",
			summary: "Fix the title typo and add the new tag.",
			args: {
				collection: "posts",
				id: postId,
				locale: "en",
				patches: [
					{ op: "replace", path: "/title", value: "Spring launch" },
					{ op: "replace", path: "/tags", value: [{ $ref: "#0/id" }] },
				],
			},
		},
	],
});

describe("change sets", () => {
	let booted: Booted;
	let agent: McpxUser;
	let reviewer: McpxUser;
	let client: Client;

	const tagCount = async (): Promise<number> =>
		(
			await booted.payload.count({
				collection: "tags",
				overrideAccess: true,
			})
		).totalDocs;

	const newPost = async (title: string): Promise<Post> =>
		await createDraft<Post>(booted.payload, "posts", { title });

	const userOf = async (email: string): Promise<McpxUser> => ({
		...(await booted.payload.create({
			collection: "users",
			data: { email, password: "mcpx-secret" },
			overrideAccess: true,
		})),
		collection: "users",
	});

	beforeAll(async () => {
		await removeDbFiles();

		booted = await bootPayload({
			key: "mcpx-integration-changes",
			db: sqliteAdapter({
				client: { url: `file:${DB_FILE}` },
				transactionOptions: {},
			}),
			plugin: {
				changes: { onPropose: pluginSink },
				collections: {
					posts: { access: { publish: false } },
					tags: true,
				},
			},
		});

		agent = await userOf("agent@example.com");
		reviewer = await userOf("editor@example.com");
		client = await createMcpxClient(booted.payload, {
			user: agent,
			scopes: ["read", "propose"],
			onPropose: clientSink,
			context: { emailId: "email-42" },
		});
	});

	afterAll(async () => {
		await client.close();
		await booted.payload.destroy();
		await removeDbFiles();
	});

	describe("the main scenario", () => {
		let post: Post;
		let changeSet: McpxChangeSet;

		beforeAll(async () => {
			post = await newPost("Sprng launch");
		});

		it("gives a read + propose agent proposeChanges and no write tool", async () => {
			const names = (await client.listTools()).tools.map((tool) => tool.name);

			expect(names).toContain("proposeChanges");
			expect(names).not.toContain("patchDocument");
			expect(names).not.toContain("createDocument");

			const direct = (await client.callTool({
				name: "patchDocument",
				arguments: {
					collection: "posts",
					id: post.id,
					locale: "en",
					patches: [{ op: "replace", path: "/title", value: "Nope" }],
				},
			})) as CallToolResult;

			expect(direct.isError).toBe(true);
		});

		it("proposes the set without writing and hands it to the client's sink", async () => {
			const result = (await client.callTool({
				name: "proposeChanges",
				arguments: exampleCall(post.id),
			})) as CallToolResult;

			expect(dataOf(result)).toEqual({
				status: "pendingReview",
				changeSetId: "review-1",
				title: `Create Tag; update Post #${String(post.id)}`,
			});

			// Nothing is written yet.
			expect(await tagCount()).toBe(0);
			expect(
				await readDraft<Post>(booted.payload, "posts", post.id),
			).toMatchObject({ title: "Sprng launch", updatedAt: post.updatedAt });

			// The agent's own sink got the set, the plugin's did not.
			expect(pluginSets).toEqual([]);
			expect(clientSets).toHaveLength(1);
			changeSet = clientSets[0]!;

			expect(parseChangeSet(changeSet)).toEqual(changeSet);
			expect(changeSet.origin).toMatchObject({
				user: { collection: "users", id: agent.id },
				scopes: ["read", "propose"],
				context: { emailId: "email-42" },
			});
			expect(changeSet.origin.principal).toBeUndefined();
			expect(changeSet.agent.title).toBe(
				"Tag the Spring launch post as press and fix its title",
			);
			expect(changeSet.operations[1]!.args).toMatchObject({
				expectedUpdatedAt: post.updatedAt,
			});
		});

		it("describes the set to the reviewer, agent text apart", async () => {
			const description = await describeChangeSet(booted.payload, {
				changeSet,
				user: reviewer,
			});

			expect(description).toEqual({
				title: `Create Tag; update Post #${String(post.id)}`,
				operations: [
					{
						kind: "create",
						entity: { kind: "collection", slug: "tags", label: "Tag" },
						agentSummary: "Create the tag press.",
						document: {},
						changes: [
							{
								pointer: "/name",
								field: "Name",
								kind: "set",
								after: { text: "press" },
							},
						],
					},
					{
						kind: "update",
						entity: { kind: "collection", slug: "posts", label: "Post" },
						agentSummary: "Fix the title typo and add the new tag.",
						document: {
							id: post.id,
							adminUrl: expect.stringMatching(
								new RegExp(`/admin/collections/posts/${String(post.id)}`),
							) as string,
						},
						changes: [
							{
								pointer: "/title",
								field: "Title",
								kind: "changed",
								before: { text: "Sprng launch" },
								after: { text: "Spring launch" },
							},
							{
								pointer: "/tags/0",
								field: "Tags",
								kind: "added",
								after: { text: "new Tag from operation 1" },
							},
						],
					},
				],
				warnings: ["Operation 1 changes Tag live: it has no drafts."],
				agent: {
					untrusted: true,
					title: "Tag the Spring launch post as press and fix its title",
					rationale:
						"The editor wrote that the post was picked up by the press and the title has a typo.",
					source: {
						kind: "email",
						ref: "<a1b2@mail.example.com>",
						label: "Re: Spring launch",
					},
				},
			});
		});

		it("applies the set once as the approver, writing drafts", async () => {
			const result = await applyChangeSet(booted.payload, {
				id: "review-1",
				changeSet,
				user: reviewer,
			});

			expect(result).toMatchObject({
				status: "applied",
				operations: [
					{ tool: "createDocument", id: expect.anything() as unknown },
					{ tool: "patchDocument", id: post.id },
				],
			});

			const [created] = (
				await booted.payload.find({ collection: "tags", overrideAccess: true })
			).docs;

			expect(created).toMatchObject({ name: "press" });
			expect(
				await readDraft<Post>(booted.payload, "posts", post.id),
			).toMatchObject({
				title: "Spring launch",
				tags: [created!.id],
				_status: "draft",
			});

			expect(
				await applyChangeSet(booted.payload, {
					id: "review-1",
					changeSet,
					user: reviewer,
				}),
			).toEqual({ status: "alreadyClaimed" });
			expect(await tagCount()).toBe(1);
		});
	});

	it("rolls the whole set back when the post changed since it was proposed", async () => {
		const post = await newPost("Autumn sale");
		const proposed = await proposeChangeSet(booted.payload, {
			user: agent,
			scopes: ["read", "propose"],
			input: {
				agent: { title: "Tag the autumn post" },
				operations: [
					{
						tool: "createDocument",
						summary: "Create the tag autumn.",
						args: {
							collection: "tags",
							locale: "en",
							data: { name: "autumn" },
						},
					},
					{
						tool: "patchDocument",
						summary: "Add the tag.",
						args: {
							collection: "posts",
							id: post.id,
							locale: "en",
							patches: [
								{ op: "replace", path: "/tags", value: [{ $ref: "#0/id" }] },
							],
						},
					},
				],
			},
		});

		expect(proposed.status).toBe("valid");
		await booted.payload.update({
			collection: "posts",
			id: post.id,
			data: { title: "Autumn sale!" },
			draft: true,
			overrideAccess: true,
		});

		const before = await tagCount();
		const result = await applyChangeSet(booted.payload, {
			id: "stale-1",
			changeSet: (proposed as { changeSet: McpxChangeSet }).changeSet,
			user: reviewer,
		});

		expect(result).toMatchObject({
			status: "failed",
			problems: [{ index: 1, reason: "stale" }],
		});
		expect(await tagCount()).toBe(before);
	});

	it("validates a direct proposal without calling a sink", async () => {
		const post = await newPost("Direct");
		const sinkCalls = pluginSets.length + clientSets.length;
		const result = await proposeChangeSet(booted.payload, {
			user: agent,
			scopes: ["read", "propose"],
			context: { emailId: "email-7" },
			input: {
				agent: { title: "Retitle" },
				operations: [
					{
						tool: "patchDocument",
						summary: "Retitle.",
						args: {
							collection: "posts",
							id: post.id,
							locale: "en",
							patches: [{ op: "replace", path: "/title", value: "Direct!" }],
						},
					},
				],
			},
		});

		expect(result).toMatchObject({
			status: "valid",
			changeSet: { origin: { context: { emailId: "email-7" } } },
		});
		expect(pluginSets.length + clientSets.length).toBe(sinkCalls);
	});

	it("refuses runAction next to another op and a forward reference", async () => {
		const result = await proposeChangeSet(booted.payload, {
			user: agent,
			scopes: ["read", "propose"],
			input: {
				agent: { title: "Mixed" },
				operations: [
					{
						tool: "patchDocument",
						summary: "Tag it.",
						args: {
							collection: "posts",
							id: 1,
							locale: "en",
							patches: [
								{ op: "replace", path: "/tags", value: [{ $ref: "#1/id" }] },
							],
						},
					},
					{
						tool: "runAction",
						summary: "Run it.",
						args: { collection: "posts", action: "translate" },
					},
				],
			},
		});

		expect(result).toEqual({
			status: "refused",
			problems: [
				{
					index: 0,
					reason: "invalid",
					message:
						'{"$ref":"#1/id"} must point at an earlier createDocument operation.',
				},
				{
					index: 1,
					reason: "invalid",
					message: "runAction must be the only operation of its change set.",
				},
			],
		});
	});

	it("returns a description on dryRun and calls no sink", async () => {
		const post = await newPost("Dry");
		const sinkCalls = clientSets.length;
		const result = (await client.callTool({
			name: "proposeChanges",
			arguments: { ...exampleCall(post.id), dryRun: true },
		})) as CallToolResult;

		expect(dataOf(result)).toMatchObject({
			status: "valid",
			description: { operations: [{ kind: "create" }, { kind: "update" }] },
		});
		expect(clientSets).toHaveLength(sinkCalls);
	});

	describe("a sink that throws", () => {
		const proposeInto = async (error: Error) => {
			const post = await newPost("Refused");
			const throwing = await createMcpxClient(booted.payload, {
				user: agent,
				scopes: ["read", "propose"],
				onPropose: () => Promise.reject(error),
			});
			const log = vi
				.spyOn(booted.payload.logger, "error")
				.mockImplementation(() => undefined);

			try {
				const result = (await throwing.callTool({
					name: "proposeChanges",
					arguments: exampleCall(post.id),
				})) as CallToolResult;

				expect(log).toHaveBeenCalledWith(
					expect.objectContaining({ err: error }),
				);
				expect(result.isError).toBe(true);

				return dataOf(result);
			} finally {
				log.mockRestore();
				await throwing.close();
			}
		};

		it("gives the agent the message of a public error", async () => {
			expect(
				await proposeInto(new APIError("The email is already handled.", 409)),
			).toEqual({
				error: "The email is already handled.",
				code: "conflict",
				status: 409,
			});
		});

		it.each([
			["a private error", new APIError("secret")],
			[
				"a validation error",
				new ValidationError({
					errors: [{ message: "secret", path: "secret" }],
				}),
			],
		])("keeps %s from the agent", async (_, error) => {
			expect(await proposeInto(error)).toEqual({
				error:
					"The change set could not be submitted for review. Nothing was proposed.",
				code: "unavailable",
			});
		});
	});

	describe("over a remote connection", () => {
		it("shows proposeChanges only with propose and uses the plugin sink", async () => {
			const proposer = await seedConnection(booted.payload, {
				scopes: "read propose",
			});
			const writer = await seedConnection(booted.payload, { scopes: "write" });
			const mcp = createMcpClient(booted, proposer.key);
			const post = await newPost("Remote");

			expect(await mcp.names()).toContain("proposeChanges");
			expect(await mcp.names()).not.toContain("patchDocument");
			expect(await createMcpClient(booted, writer.key).names()).not.toContain(
				"proposeChanges",
			);

			const result = await mcp.call("proposeChanges", exampleCall(post.id));

			expect(result.data).toMatchObject({
				status: "pendingReview",
				changeSetId: `plugin-${String(pluginSets.length)}`,
			});
			expect(pluginSets.at(-1)?.origin.principal).toBe(
				`connection:${String(proposer.connectionId)}`,
			);

			// The tool call's own request kept its scopes.
			expect(await mcp.names()).not.toContain("patchDocument");
		});

		it("checks the connection again at apply and refuses a revoked one", async () => {
			const proposer = await seedConnection(booted.payload, {
				scopes: "read propose",
			});
			const mcp = createMcpClient(booted, proposer.key);
			const propose = async (title: string): Promise<McpxChangeSet> => {
				const post = await newPost(title);

				await mcp.call("proposeChanges", {
					title: "Retitle",
					operations: [
						{
							tool: "patchDocument",
							summary: "Retitle.",
							args: {
								collection: "posts",
								id: post.id,
								locale: "en",
								patches: [
									{ op: "replace", path: "/title", value: `${title}!` },
								],
							},
						},
					],
				});

				return pluginSets.at(-1)!;
			};

			const narrowed = await propose("Narrowed");
			const trashed = await propose("Trashed");
			const live = await propose("Live");
			const deleted = await propose("Deleted");
			const apply = async (id: string, changeSet: McpxChangeSet) =>
				await applyChangeSet(booted.payload, {
					id,
					changeSet,
					user: reviewer,
				});
			const setScopes = async (scopes: string) =>
				await booted.payload.update({
					collection: MCPX_CONNECTIONS_SLUG as never,
					id: proposer.connectionId,
					data: { scopes },
					trash: true,
					overrideAccess: true,
				});
			const forbidden = {
				status: "failed",
				problems: [{ reason: "forbidden" }],
			};

			expect(await apply("live-1", live)).toMatchObject({
				status: "applied",
			});

			await setScopes("read");

			expect(await apply("narrowed-1", narrowed)).toMatchObject(forbidden);

			await setScopes("read propose");
			await trashConnection(booted.payload, proposer.connectionId);

			expect(await apply("trashed-1", trashed)).toMatchObject(forbidden);

			// A restored native-key row starts at `read`, so its owner grants `propose` again.
			await booted.payload.update({
				collection: MCPX_CONNECTIONS_SLUG as never,
				id: proposer.connectionId,
				data: { deletedAt: null },
				trash: true,
				overrideAccess: true,
			});
			await setScopes("read propose");

			expect(await apply("trashed-2", trashed)).toMatchObject({
				status: "applied",
			});

			await booted.payload.delete({
				collection: MCPX_CONNECTIONS_SLUG as never,
				id: proposer.connectionId,
				overrideAccess: true,
			});

			expect(await apply("deleted-1", deleted)).toMatchObject(forbidden);
		});
	});
});
