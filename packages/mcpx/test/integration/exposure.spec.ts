import { sqliteAdapter } from "@payloadcms/db-sqlite";
import { buildConfig } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";
import { mcpxPlugin } from "../../src/index.js";
import { optionsOf } from "../../src/plugin.js";

import type { McpClient } from "./helpers/mcp.js";
import type { Booted } from "./helpers/payload.js";
import type { McpxPluginOptions } from "../../src/index.js";
import type { CollectionConfig } from "payload";

/*
 * Write tools need `updatedAt`, so default exposure reads this one only.
 * Payload 4 turns versions on by default, which need timestamps.
 */
const stamps: CollectionConfig = {
	slug: "stamps",
	timestamps: false,
	versions: false,
	fields: [{ name: "title", type: "text" }],
};

interface Listed {
	slug: string;
	write: boolean;
}

/**
 * Without `collections`, mcpx exposes every collection and global it can
 * serve, skipping or reducing the rest with a note instead of failing.
 */
describe("default exposure", () => {
	let booted: Booted;
	let mcp: McpClient;

	beforeAll(async () => {
		booted = await bootPayload({
			key: "mcpx-integration-exposure",
			collections: [stamps],
			// Unsets the fixture's allow-lists.
			plugin: {
				collections: undefined,
				globals: undefined,
			} as unknown as Partial<McpxPluginOptions>,
		});
		mcp = createMcpClient(booted, (await seedConnection(booted.payload)).key);
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	it("exposes every plain collection and global, but no auth, internal or mcpx one", async () => {
		const { data } = await mcp.call("listCapabilities");
		const collections = (data["collections"] as Listed[]).map(
			(entry) => entry.slug,
		);
		const globals = (data["globals"] as Listed[]).map((entry) => entry.slug);

		expect(collections).toEqual(
			expect.arrayContaining(["pages", "posts", "tags", "notes", "stamps"]),
		);
		expect(collections).not.toContain("users");
		expect(collections).not.toContain("customers");
		expect(collections).not.toContain("mcpx-connections");
		expect(collections).not.toContain("mcpx-api-keys");
		expect(collections.filter((slug) => slug.startsWith("payload-"))).toEqual(
			[],
		);
		expect(globals).toEqual(
			expect.arrayContaining(["site-settings", "banner"]),
		);
	});

	it("reads a collection without timestamps and notes why it cannot write", async () => {
		const { data } = await mcp.call("listCapabilities");

		expect(
			(data["collections"] as Listed[]).find(
				(entry) => entry.slug === "stamps",
			),
		).toMatchObject({ write: false });
		expect(optionsOf(booted.payload).exposureNotes).toContainEqual(
			expect.stringContaining('"stamps" has timestamps disabled'),
		);
	});

	it("offers no delete", async () => {
		expect(await mcp.names()).not.toContain("deleteDocument");
	});
});

describe("a config without an auth collection", () => {
	it("fails at config build", async () => {
		await expect(
			buildConfig({
				secret: "mcpx-test-secret",
				db: sqliteAdapter({ client: { url: ":memory:" } }),
				collections: [{ slug: "notes", fields: [] }],
				plugins: [mcpxPlugin({})],
				typescript: { autoGenerate: false },
			}),
		).rejects.toThrow(
			"mcpx needs an auth collection; add one or set admin.user",
		);
	});
});
