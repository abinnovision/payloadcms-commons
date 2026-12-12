import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";
import { reachAccess } from "../fixtures/config.js";

import type { McpClient } from "./helpers/mcp.js";
import type { Booted } from "./helpers/payload.js";

const CACHE_KEY = "mcpx-integration-live-writes";

const DRAFTS_ONLY = "drafts-only@live-writes.test";

// The drafts-only key reaches pages alone, which keep drafts.
const reach = reachAccess({ [DRAFTS_ONLY]: { pages: ["read", "update"] } });

describe("live writes", () => {
	let booted: Booted;
	let live: McpClient;
	let draftsOnly: McpClient;

	beforeAll(async () => {
		booted = await bootPayload({
			key: CACHE_KEY,
			plugin: {
				collections: {
					pages: { access: { publish: false } },
					tags: { access: reach("tags") },
				},
				globals: { banner: { access: reach("banner", ["read", "update"]) } },
			},
		});

		live = createMcpClient(
			booted,
			(await seedConnection(booted.payload, { preset: "write" })).key,
		);
		draftsOnly = createMcpClient(
			booted,
			(
				await seedConnection(booted.payload, {
					preset: "write",
					user: { email: DRAFTS_ONLY },
				})
			).key,
		);
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	const descriptionOf = async (name: string, mcp: McpClient): Promise<string> =>
		(await mcp.list()).find((tool) => tool.name === name)?.description ?? "";

	it("names the targets that write live in the write tool descriptions", async () => {
		const patch = await descriptionOf("patchDocument", live);
		const create = await descriptionOf("createDocument", live);

		expect(patch).toContain("Writes to tags, banner go live immediately.");
		expect(create).toContain("Writes to tags go live immediately.");
	});

	it("leaves the write tool descriptions draft-only for every other key", async () => {
		const descriptions = await Promise.all(
			["patchDocument", "createDocument"].map((name) =>
				descriptionOf(name, draftsOnly),
			),
		);

		for (const description of descriptions) {
			expect(description).toContain("Every write is saved as a draft.");
			expect(description).not.toContain("banner");
		}
	});

	it("writes a collection without drafts live, as the description says", async () => {
		const result = await live.call("createDocument", {
			collection: "tags",
			locale: "en",
			data: { name: "Live" },
		});

		expect(result.isError).toBe(false);

		const doc = await booted.payload.findByID({
			collection: "tags",
			id: result.data["id"] as number | string,
			overrideAccess: true,
		});

		expect(doc).toMatchObject({ name: "Live" });
		expect(doc).not.toHaveProperty("_status");
	});
});
