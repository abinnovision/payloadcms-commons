import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { collectionEnumOf, createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";
import { reachAccess } from "../fixtures/config.js";

import type { Booted } from "./helpers/payload.js";

const CACHE_KEY = "mcpx-integration-capabilities";

const TAGS_ONLY = "tags-only@capabilities.test";

// The tags-only key reads tags alone.
const reach = reachAccess({ [TAGS_ONLY]: { tags: ["read"] } });

const BUILTIN = [
	"listCapabilities",
	"describeSchema",
	"findDocuments",
	"getDocument",
	"findVersions",
	"patchDocument",
	"createDocument",
	"duplicateDocument",
	"validateDocument",
];

const WRITE_TOOLS = [
	"patchDocument",
	"createDocument",
	"duplicateDocument",
	"validateDocument",
];

describe("capabilities", () => {
	let booted: Booted;
	const keys = { full: "", readOnly: "", tagsOnly: "" };

	beforeAll(async () => {
		booted = await bootPayload({
			key: CACHE_KEY,
			plugin: {
				collections: {
					pages: { access: { ...reach("pages"), publish: false } },
					posts: { access: { ...reach("posts"), publish: false } },
					tags: { access: { update: false } },
				},
			},
		});
		keys.full = (await seedConnection(booted.payload)).key;
		keys.readOnly = (
			await seedConnection(booted.payload, { preset: "read" })
		).key;
		keys.tagsOnly = (
			await seedConnection(booted.payload, {
				preset: "read",
				user: { email: TAGS_ONLY },
			})
		).key;
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	it("lists every builtin tool plus the enabled custom tool for a full key", async () => {
		const names = await createMcpClient(booted, keys.full).names();

		expect(names).toEqual([...BUILTIN, "echo", "whichCollection"]);
	});

	it("hides the write tools and the custom tool from a read-only key", async () => {
		const names = await createMcpClient(booted, keys.readOnly).names();

		expect(names).toEqual(BUILTIN.filter((n) => !WRITE_TOOLS.includes(n)));
	});

	it("narrows the collection enums to what the key may reach", async () => {
		const full = await createMcpClient(booted, keys.full).list();
		const tagsOnly = await createMcpClient(booted, keys.tagsOnly).list();

		expect(
			collectionEnumOf(full.find((t) => t.name === "findDocuments")),
		).toEqual(["pages", "posts", "tags"]);
		expect(
			collectionEnumOf(full.find((t) => t.name === "patchDocument")),
		).toEqual(["pages", "posts"]);
		expect(
			collectionEnumOf(tagsOnly.find((t) => t.name === "findDocuments")),
		).toEqual(["tags"]);
		expect(tagsOnly.map((t) => t.name)).not.toContain("patchDocument");
	});

	it("reports the key's capabilities in listCapabilities", async () => {
		const full = await createMcpClient(booted, keys.full).call(
			"listCapabilities",
		);
		const readOnly = await createMcpClient(booted, keys.readOnly).call(
			"listCapabilities",
		);

		expect(full.isError).toBe(false);
		expect(full.data["collections"]).toEqual([
			expect.objectContaining({
				slug: "pages",
				description: "Marketing pages rendered on the public site.",
				read: true,
				write: true,
				create: true,
				drafts: true,
				draftValidation: false,
				idType: "number",
			}),
			expect.objectContaining({ slug: "posts", read: true, write: true }),
			expect.objectContaining({
				slug: "tags",
				read: true,
				write: false,
				create: false,
			}),
		]);
		expect(full.data["locales"]).toEqual({
			codes: ["en", "de"],
			default: "en",
		});
		expect(full.data["limits"]).toEqual({ maxLimit: 25, maxDepth: 1 });
		expect(full.data["tools"]).toEqual(["echo", "whichCollection"]);

		expect(readOnly.data["tools"]).toEqual([]);
		expect(readOnly.data["collections"]).toEqual([
			expect.objectContaining({ slug: "pages", write: false }),
			expect.objectContaining({ slug: "posts", write: false }),
			expect.objectContaining({ slug: "tags", write: false }),
		]);
	});

	it("reports diagnostics in listCapabilities by default", async () => {
		const { data } = await createMcpClient(booted, keys.full).call(
			"listCapabilities",
		);

		expect(data["server"]).toEqual({
			name: "payloadcms-mcpx",
			version: expect.any(String),
			repository: expect.stringContaining("payloadcms-commons"),
			issues: expect.stringContaining("/issues"),
		});
	});

	it("refuses a collection outside the key's enum", async () => {
		const result = await createMcpClient(booted, keys.tagsOnly).call(
			"findDocuments",
			{ collection: "pages" },
		);

		expect(result.isError).toBe(true);
		expect(result.text).toMatch(/validation|invalid/i);
	});
});
