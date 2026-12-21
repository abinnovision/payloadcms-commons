import { handleEndpoints } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { collectionEnumOf, createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection, USER } from "./helpers/payload.js";
import { ensureAccessWrapped } from "../../src/access.js";
import { actAs } from "../../src/endpoint/handler.js";
import { hasScope } from "../../src/index.js";
import { createMcpxClient } from "../../src/local.js";
import { optionsOf } from "../../src/plugin.js";
import { createLocalRequest } from "../../src/request.js";
import { buildFixtureConfig } from "../fixtures/config.js";

import type { Booted } from "./helpers/payload.js";
import type { McpxPluginOptions } from "../../src/index.js";
import type { McpxUser } from "../../src/types.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Access, CollectionConfig } from "payload";

const CACHE_KEY = "mcpx-integration-access";

const memos: CollectionConfig = {
	slug: "memos",
	fields: [
		{ name: "title", type: "text" },
		{ name: "author", type: "relationship", relationTo: "users" },
	],
};

const own: Access = ({ req }) => ({ author: { equals: req.user?.id } });

const authored = (
	slug: string,
	extra: Partial<CollectionConfig> = {},
): CollectionConfig => ({
	slug,
	fields: [
		{ name: "title", type: "text" },
		{ name: "author", type: "relationship", relationTo: "users" },
	],
	...extra,
});

// Every user reads every notice; publishing is held to the author.
const notices = authored("notices", { versions: { drafts: true } });

const bins = authored("bins", { trash: true });

// Granted by the `crm` app scope alone.
const accounts = authored("accounts");

const crm: Access = ({ req }) => hasScope(req, "crm");

const EDITOR = "editor@access.test";

// Drafts only the editor may publish, and drafts nobody may publish.
const bulletins = authored("bulletins", { versions: { drafts: true } });
const frozen = authored("frozen", { versions: { drafts: true } });
const broken = authored("broken", { versions: { drafts: true } });

// Versioned; a connection reads only its own logs.
const logs = authored("logs", { versions: true });

// Every user reads every card; its document action is held to the author.
const cards = authored("cards", {
	endpoints: [
		{
			path: "/:id/stamp",
			method: "post",
			handler: () => Response.json({ stamped: true }),
			custom: { mcpx: { name: "stamp", description: "Stamps a card." } },
		},
	],
});

const plugin: Partial<McpxPluginOptions> = {
	collections: {
		memos: { access: { read: own, update: own } },
		tags: { access: { update: () => true } },
		notices: { access: { publish: own } },
		bulletins: {
			access: { publish: ({ req }) => req.user?.email === EDITOR },
		},
		frozen: { access: { publish: false } },
		broken: {
			access: {
				publish: () => {
					throw new Error("broken rule");
				},
			},
		},
		accounts: { access: { read: crm, create: crm, update: crm } },
		bins: { access: { delete: true } },
		cards: { access: { update: own } },
		logs: { access: { read: own } },
	},
	actions: true,
	scopes: {
		reports: { label: "Run site reports" },
		crm: { label: "Customer records" },
	},
};

describe("scopes enforced through Payload access", () => {
	let booted: Booted;
	let writer: Awaited<ReturnType<typeof seedConnection>>;
	let reader: Awaited<ReturnType<typeof seedConnection>>;
	let mineId: number | string;
	let theirsId: number | string;
	let tagId: number | string;

	const rest = async (
		method: string,
		path: string,
		args: { cookie?: string; body?: unknown } = {},
	): Promise<Response> =>
		await handleEndpoints({
			config: booted.config,
			payloadInstanceCacheKey: booted.cacheKey,
			request: new Request(`http://localhost/api/${path}`, {
				method,
				headers: {
					"content-type": "application/json",
					...(args.cookie === undefined ? {} : { cookie: args.cookie }),
				},
				...(args.body === undefined ? {} : { body: JSON.stringify(args.body) }),
			}),
		});

	// Memos are titled, tags named.
	const patchTitle = (key: string, collection: string, id: number | string) =>
		createMcpClient(booted, key).call("patchDocument", {
			collection,
			id,
			locale: "en",
			patches: [
				{
					op: "replace",
					path: collection === "tags" ? "/name" : "/title",
					value: "Changed",
				},
			],
		});

	const titleOf = async (id: number | string) =>
		(
			(await booted.payload.findByID({
				collection: "memos" as never,
				id,
				overrideAccess: true,
			})) as { title?: string }
		).title;

	beforeAll(async () => {
		booted = await bootPayload({
			key: CACHE_KEY,
			collections: [
				memos,
				notices,
				bins,
				cards,
				logs,
				bulletins,
				frozen,
				broken,
				accounts,
			],
			plugin,
		});

		const { payload } = booted;

		writer = await seedConnection(payload, { scopes: "write" });
		reader = await seedConnection(payload, { scopes: "read" });

		const memo = (title: string, author: number | string) =>
			payload.create({
				collection: "memos" as never,
				data: { title, author },
				overrideAccess: true,
			});

		mineId = (await memo("Mine", writer.userId)).id;
		theirsId = (await memo("Theirs", reader.userId)).id;
		tagId = (
			await payload.create({
				collection: "tags",
				data: { name: "News" },
				overrideAccess: true,
			})
		).id;
		await payload.create({
			collection: "users",
			data: USER,
			overrideAccess: true,
		});
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	it("keeps a read connection from writing and lists nothing writable", async () => {
		const mcp = createMcpClient(booted, reader.key);
		const capabilities = await mcp.call("listCapabilities");

		expect(await mcp.names()).not.toContain("patchDocument");
		expect(
			(capabilities.data["collections"] as { write: boolean }[]).every(
				(entry) => !entry.write,
			),
		).toBe(true);
		expect((await patchTitle(reader.key, "memos", theirsId)).isError).toBe(
			true,
		);
		expect(await titleOf(theirsId)).toBe("Theirs");
	});

	it("does not let access returning true widen a read connection", async () => {
		expect((await patchTitle(reader.key, "tags", tagId)).isError).toBe(true);
		expect((await patchTitle(writer.key, "tags", tagId)).isError).toBe(false);
	});

	it("limits patchDocument and findDocuments to what a Where allows", async () => {
		const mcp = createMcpClient(booted, writer.key);
		const found = await mcp.call("findDocuments", { collection: "memos" });

		expect(
			(found.data["docs"] as { title: string }[]).map((doc) => doc.title),
		).toEqual(["Mine"]);
		expect((await patchTitle(writer.key, "memos", mineId)).isError).toBe(false);
		expect((await patchTitle(writer.key, "memos", theirsId)).isError).toBe(
			true,
		);
		expect(await titleOf(theirsId)).toBe("Theirs");
	});

	it("grants a collection by app scope through its access rules", async () => {
		const { payload } = booted;
		const { id } = await payload.create({
			collection: "accounts" as never,
			data: { title: "Acme" },
			overrideAccess: true,
		});
		const reach = async (scopes: string) => {
			const seeded = await seedConnection(payload, { scopes });
			const user: McpxUser = {
				...(await payload.findByID({
					collection: "users",
					id: seeded.userId,
					overrideAccess: true,
				})),
				collection: "users",
			};
			const req = await createLocalRequest(payload, user);

			await actAs(req, optionsOf(payload), user, {
				scopes: new Set(scopes.split(" ")),
			});

			return {
				listed: collectionEnumOf(
					(await createMcpClient(booted, seeded.key).list()).find(
						(tool) => tool.name === "findDocuments",
					),
				).includes("accounts"),
				read: await payload
					.findByID({
						collection: "accounts" as never,
						id,
						overrideAccess: false,
						req,
					})
					.then(
						() => true,
						() => false,
					),
			};
		};

		expect(await reach("read")).toEqual({ listed: false, read: false });
		expect(await reach("read crm")).toEqual({ listed: true, read: true });
	});

	it("leaves REST unchanged for a signed-in user and refuses an anonymous one", async () => {
		const { token } = await booted.payload.login({
			collection: "users",
			data: USER,
		});
		const cookie = `payload-token=${String(token)}`;
		const listed = await rest("GET", "memos", { cookie });

		expect(listed.status).toBe(200);
		expect(((await listed.json()) as { totalDocs: number }).totalDocs).toBe(2);
		expect(
			(
				await rest("PATCH", `tags/${String(tagId)}`, {
					cookie,
					body: { name: "Signed in" },
				})
			).status,
		).toBe(200);
		expect((await rest("GET", "tags")).status).toBe(403);
		expect(
			(await rest("PATCH", `tags/${String(tagId)}`, { body: { name: "x" } }))
				.status,
		).toBe(403);
	});

	it("still refuses a read connection after a reload swaps in a new config", async () => {
		const { payload } = booted;
		const previous = {
			config: payload.config,
			collections: payload.collections,
		};
		const config = await buildFixtureConfig({
			collections: [
				memos,
				notices,
				bins,
				cards,
				logs,
				bulletins,
				frozen,
				broken,
				accounts,
			],
			plugin,
		});

		// What Payload's dev `reload()` assigns, without `onInit`.
		payload.config = config;
		payload.collections = Object.fromEntries(
			config.collections.map((collection) => [
				collection.slug,
				{ ...previous.collections[collection.slug], config: collection },
			]),
		);

		try {
			expect((await patchTitle(reader.key, "tags", tagId)).isError).toBe(true);
			expect((await patchTitle(writer.key, "memos", theirsId)).isError).toBe(
				true,
			);
		} finally {
			payload.config = previous.config;
			payload.collections = previous.collections;
		}
	});

	describe("publish", () => {
		const notice = async (author: number | string) =>
			(
				await booted.payload.create({
					collection: "notices" as never,
					data: { title: "Draft", author },
					draft: true,
					overrideAccess: true,
				})
			).id;

		it("is not offered to a write connection", async () => {
			expect(await createMcpClient(booted, writer.key).names()).not.toContain(
				"publishDocument",
			);
		});

		it("publishes for a publish connection, only where its Where matches", async () => {
			const publisher = await seedConnection(booted.payload);
			const mcp = createMcpClient(booted, publisher.key);
			const publish = async (id: number | string) =>
				await mcp.call("publishDocument", { collection: "notices", id });

			expect((await publish(await notice(publisher.userId))).isError).toBe(
				false,
			);
			expect((await publish(await notice(reader.userId))).isError).toBe(true);
		});

		it("lists a collection as publishable only where its publish rule allows the user", async () => {
			const publishable = async (key: string) => {
				const mcp = createMcpClient(booted, key);
				const capabilities = await mcp.call("listCapabilities");

				return {
					listed: collectionEnumOf(
						(await mcp.list()).find((t) => t.name === "publishDocument"),
					),
					flagged: (
						capabilities.data["collections"] as {
							slug: string;
							publish: boolean;
						}[]
					)
						.filter((entry) => entry.publish)
						.map((entry) => entry.slug),
				};
			};

			const editor = await publishable(
				(await seedConnection(booted.payload, { user: { email: EDITOR } })).key,
			);
			const other = await publishable(
				(await seedConnection(booted.payload)).key,
			);

			for (const { listed, flagged } of [editor, other]) {
				expect(listed).toEqual(flagged);
				expect(listed).toContain("notices");
				expect(listed).not.toContain("frozen");
				expect(listed).not.toContain("broken");
			}

			expect(editor.listed).toContain("bulletins");
			expect(other.listed).not.toContain("bulletins");
		});
	});

	describe("trash", () => {
		let userOf: () => Promise<McpxUser>;

		beforeAll(() => {
			userOf = async () => ({
				...(await booted.payload.findByID({
					collection: "users",
					id: reader.userId,
					overrideAccess: true,
				})),
				collection: "users",
			});
		});

		it("lets a read delete connection trash, but not restore or patch", async () => {
			const { payload } = booted;
			const user = await userOf();
			const { id } = await payload.create({
				collection: "bins" as never,
				data: { title: "Old" },
				overrideAccess: true,
			});
			const client = await createMcpxClient(payload, {
				user,
				scopes: ["read", "delete"],
			});
			const call = async (name: string, args: Record<string, unknown>) =>
				(await client.callTool({ name, arguments: args })) as CallToolResult;

			try {
				expect(
					(await call("deleteDocument", { collection: "bins", id })).isError,
				).toBeFalsy();
				expect(
					(
						await call("patchDocument", {
							collection: "bins",
							id,
							patches: [{ op: "replace", path: "/title", value: "New" }],
						})
					).isError,
				).toBe(true);
			} finally {
				await client.close();
			}

			const req = await createLocalRequest(payload, user);

			await actAs(req, optionsOf(payload), user, {
				scopes: new Set(["read", "delete"]),
			});
			await expect(
				payload.update({
					collection: "bins" as never,
					id,
					data: { deletedAt: null },
					trash: true,
					overrideAccess: false,
					req,
				}),
			).rejects.toThrow();

			const stored = (await payload.findByID({
				collection: "bins" as never,
				id,
				trash: true,
				overrideAccess: true,
			})) as { deletedAt?: string | null; title?: string };

			expect(stored.deletedAt).toBeTruthy();
			expect(stored.title).toBe("Old");
		});
	});

	it("refuses a document action on an id outside the update Where", async () => {
		const card = async (author: number | string) =>
			(
				await booted.payload.create({
					collection: "cards" as never,
					data: { title: "Card", author },
					overrideAccess: true,
				})
			).id;
		const mcp = createMcpClient(booted, writer.key);
		const stamp = async (id: number | string) =>
			await mcp.call("runAction", { collection: "cards", action: "stamp", id });

		expect((await stamp(await card(writer.userId))).isError).toBe(false);
		expect((await stamp(await card(reader.userId))).isError).toBe(true);
	});

	it("moves a read Where onto the versions it lists", async () => {
		const { payload } = booted;
		const log = async (author: number | string) => {
			const { id } = await payload.create({
				collection: "logs" as never,
				data: { title: "One", author },
				overrideAccess: true,
			});

			await payload.update({
				collection: "logs" as never,
				id,
				data: { title: "Two" },
				overrideAccess: true,
			});

			return id;
		};

		const mineLog = await log(writer.userId);

		await log(reader.userId);

		const found = await createMcpClient(booted, writer.key).call(
			"findVersions",
			{ collection: "logs", id: mineLog },
		);

		expect(found.isError).toBe(false);
		expect(found.data["totalDocs"]).toBe(2);

		const user: McpxUser = {
			...(await payload.findByID({
				collection: "users",
				id: writer.userId,
				overrideAccess: true,
			})),
			collection: "users",
		};
		const req = await createLocalRequest(payload, user);

		await actAs(req, optionsOf(payload), user, {
			scopes: new Set(["read"]),
		});

		const { docs } = await payload.findVersions({
			collection: "logs" as never,
			depth: 0,
			overrideAccess: false,
			req,
		});

		expect(docs.map((doc) => doc.parent)).toEqual([mineLog, mineLog]);
	});

	it("wraps a config once however often it is asked", () => {
		const { payload } = booted;
		const collection = payload.config.collections.find(
			({ slug }) => slug === "memos",
		);
		const read = collection?.access.read;

		ensureAccessWrapped(payload, optionsOf(payload));

		expect(collection?.access.read).toBe(read);
	});
});
