import { inMemoryKVAdapter } from "payload";
import { describe, expect, it } from "vitest";

import { leaseKvSlug, leasePrefixes } from "./lease.js";
import { buildFixtureConfig } from "../../test/fixtures/config.js";

describe("leaseKvSlug", () => {
	it("names the collection of Payload's database KV", async () => {
		expect(leaseKvSlug(await buildFixtureConfig())).toBe("payload-kv");
	});

	it("is undefined for a KV outside the database", async () => {
		expect(
			leaseKvSlug(await buildFixtureConfig({ kv: inMemoryKVAdapter() })),
		).toBeUndefined();
	});
});

describe("leasePrefixes", () => {
	it("keys grants by the full principal", () => {
		expect(leasePrefixes("agent:7")).toEqual({
			prefix: "mcpx-grant:agent:7:",
			usedPrefix: "mcpx-grant-used:agent:7:",
		});
	});
});
