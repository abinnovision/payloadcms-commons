import { handleEndpoints } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection, USER } from "./helpers/payload.js";
import { ensureAccessWrapped } from "../../src/access.js";
import { optionsOf } from "../../src/plugin.js";
import { buildFixtureConfig } from "../fixtures/config.js";

import type { Booted } from "./helpers/payload.js";
import type { McpxPluginOptions } from "../../src/index.js";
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

const plugin: Partial<McpxPluginOptions> = {
	collections: {
		memos: { access: { read: own, update: own } },
		tags: { access: { update: () => true } },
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
			collections: [memos],
			plugin,
		});

		const { payload } = booted;

		writer = await seedConnection(payload, { preset: "write" });
		reader = await seedConnection(payload, { preset: "read" });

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
			(capabilities.data["collections"] as { write: boolean }[]).map(
				(entry) => entry.write,
			),
		).toEqual([false, false]);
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
		const config = await buildFixtureConfig({ collections: [memos], plugin });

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
