import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";
import { reachAccess } from "../fixtures/config.js";
import { strategyUsers } from "../fixtures/security.js";

import type { Booted } from "./helpers/payload.js";

const CACHE_KEY = "mcpx-integration-tools-list";

/*
 * Byte-for-byte lock on everything the model reads. Output is serialised as
 * returned, with no key sorting or text normalisation, so any change to a
 * description, schema or the instructions shows up in the snapshot diff.
 */
const SNAPSHOTS = "./__snapshots__/tools-list";

// The scopes each labelled connection is seeded with.
const KEYS: Record<string, string> = {
	full: "publish delete",
	"read-only": "read",
	"collections-only": "publish delete",
	/* May write the upload collection, which createDocument leaves out. */
	uploads: "write",
	"globals-only": "publish delete",
	"no-versions": "write",
	/* Write without read: writing needs read, so no write tools are offered. */
	"write-only": "write",
	/* May ask to delete, permanently in tags. */
	deletes: "publish delete",
	"drafts-only": "write",
};

const emailOf = (label: string): string => `${label}@tools-list.test`;

const R = ["read"];
const RW = ["read", "create", "update"];
const RD = ["read", "delete"];

// What each labelled key reaches; read-only is not narrowed.
const REACH: Record<string, Record<string, string[]>> = {
	full: {
		pages: RW,
		posts: RW,
		tags: RW,
		notes: RW,
		snippets: RW,
		media: R,
		"site-settings": RW,
		banner: RW,
	},
	"collections-only": {
		pages: RW,
		posts: RW,
		tags: RW,
		notes: RW,
		snippets: RW,
		media: R,
	},
	uploads: { pages: RW, media: RW },
	/* No collection: createDocument, findDocuments and findVersions are left out. */
	"globals-only": { "site-settings": RW, banner: RW },
	/* Reaches no entity with exposed versions. */
	"no-versions": { tags: RW, banner: RW },
	"write-only": { posts: ["create", "update"] },
	deletes: { pages: RD, tags: RD },
	"deletes-strategy": { pages: RD, tags: RD },
	/* Every write lands as a draft: no live-write slug. */
	"drafts-only": { posts: RW, pages: R },
};

const reach = reachAccess(
	Object.fromEntries(
		Object.entries(REACH).map(([label, slugs]) => [emailOf(label), slugs]),
	),
);

const ALL = ["read", "create", "update", "delete"];
const GLOBAL = ["read", "update"];

/*
 * Characters a model reads per tool: the description plus every parameter
 * description, as the largest of all keys.
 */
const BUDGET: Record<string, number> = {
	describeSchema: 1700,
	patchDocument: 1700,
	getDocument: 1200,
	createDocument: 800,
	deleteDocument: 800,
	publishDocument: 700,
};

const DEFAULT_BUDGET = 600;

const INSTRUCTIONS_BUDGET = 1000;

const descriptionsIn = (schema: unknown): string[] => {
	if (Array.isArray(schema)) {
		return schema.flatMap(descriptionsIn);
	}

	if (typeof schema !== "object" || schema === null) {
		return [];
	}

	return Object.entries(schema).flatMap(([key, value]) =>
		key === "description" && typeof value === "string"
			? [value]
			: descriptionsIn(value),
	);
};

describe("tools/list and initialize", () => {
	let booted: Booted;
	let keys: Record<string, string>;
	let userId: number | string;

	beforeAll(async () => {
		booted = await bootPayload({
			key: CACHE_KEY,
			// A strategy granting reads and deletes.
			users: strategyUsers(["read", "delete"]),
			plugin: {
				collections: {
					pages: { access: reach("pages", ALL) },
					posts: { access: { ...reach("posts"), publish: false } },
					tags: { access: reach("tags", ALL) },
					notes: { access: reach("notes") },
					snippets: { access: reach("snippets") },
					media: { access: reach("media") },
				},
				globals: {
					"site-settings": { access: reach("site-settings", GLOBAL) },
					banner: { access: reach("banner", GLOBAL) },
				},
				tools: [],
			},
		});

		keys = {};

		for (const [label, scopes] of Object.entries(KEYS)) {
			const seeded = await seedConnection(booted.payload, {
				scopes,
				user: { email: emailOf(label) },
			});

			keys[label] = seeded.key;
		}

		userId = (
			await seedConnection(booted.payload, {
				user: { email: emailOf("deletes-strategy") },
			})
		).userId;
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	it.each(Object.keys(KEYS))("lists the tools a %s key sees", async (label) => {
		const tools = await createMcpClient(booted, keys[label]).list();

		await expect(`${JSON.stringify(tools, null, 2)}\n`).toMatchFileSnapshot(
			`${SNAPSHOTS}.${label}.tools.snap`,
		);
	});

	it("lists the tools a strategy granting deletes sees", async () => {
		const tools = await createMcpClient(
			booted,
			`test-${String(userId)}`,
		).list();

		await expect(`${JSON.stringify(tools, null, 2)}\n`).toMatchFileSnapshot(
			`${SNAPSHOTS}.deletes-strategy.tools.snap`,
		);
	});

	it("keeps the text of each tool of every key within its budget", async () => {
		const overBudget: string[] = [];

		for (const label of Object.keys(KEYS)) {
			const mcp = createMcpClient(booted, keys[label]);

			for (const tool of await mcp.list()) {
				const length = [
					tool.description ?? "",
					...descriptionsIn(tool.inputSchema),
				].join("").length;

				if (length > (BUDGET[tool.name] ?? DEFAULT_BUDGET)) {
					overBudget.push(`${label}: ${tool.name}`);
				}
			}

			if ((await mcp.instructions()).length > INSTRUCTIONS_BUDGET) {
				overBudget.push(`${label}: instructions`);
			}
		}

		expect(overBudget).toEqual([]);
	});

	it.each(Object.keys(KEYS))(
		"uses no em-dash in what a %s key reads",
		async (label) => {
			const mcp = createMcpClient(booted, keys[label]);
			const text =
				JSON.stringify(await mcp.list()) + (await mcp.instructions());

			expect(text).not.toContain("\u2014");
		},
	);

	it.each(Object.keys(KEYS))(
		"states the instructions a %s key receives",
		async (label) => {
			const instructions = await createMcpClient(
				booted,
				keys[label],
			).instructions();

			expect(instructions).not.toBe("");
			await expect(instructions).toMatchFileSnapshot(
				`${SNAPSHOTS}.${label}.instructions.txt`,
			);
		},
	);
});
