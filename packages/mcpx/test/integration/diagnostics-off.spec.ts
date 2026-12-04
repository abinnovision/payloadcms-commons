import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";

import type { Booted } from "./helpers/payload.js";

describe("diagnostics: false", () => {
	let booted: Booted;
	let key: string;

	beforeAll(async () => {
		booted = await bootPayload({
			key: "mcpx-integration-diagnostics-off",
			plugin: { diagnostics: false },
		});
		key = (await seedConnection(booted.payload)).key;
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	it("leaves the server block out of listCapabilities", async () => {
		const { data } = await createMcpClient(booted, key).call(
			"listCapabilities",
		);

		expect(data).not.toHaveProperty("server");
	});
});
