import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { migrate, seedLegacyKey } from "./helpers/legacy.js";
import { createMcpClient } from "./helpers/mcp.js";
import { bootPayload } from "./helpers/payload.js";
import { up } from "../../src/migrations/index.js";

import type { Booted } from "./helpers/payload.js";

describe("2.x keys under a custom slug", () => {
	let booted: Booted;

	beforeAll(async () => {
		booted = await bootPayload({
			key: "mcpx-integration-legacy-slug",
			plugin: { legacyApiKeys: { slug: "old-keys" } },
		});
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	it("copies and serves keys from the custom slug", async () => {
		const { payload } = booted;
		const user = await payload.create({
			collection: "users",
			data: { email: "custom-slug@example.com", password: "legacy-secret" },
			overrideAccess: true,
		});
		const key = await seedLegacyKey(payload, "old-keys", user.id, {
			label: "custom",
			capabilities: { collections: { pages: { read: true } } },
		});

		expect(payload.collections["mcpx-api-keys" as never]).toBeUndefined();

		await up(migrate(payload));

		expect((await createMcpClient(booted, key).rpc("tools/list")).status).toBe(
			200,
		);
	});
});
