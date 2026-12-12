import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { hasScope } from "../../src/index.js";
import { mcpxUpstream } from "../../src/upstream/index.js";
import { serveNotesUpstream } from "../builders/upstream.js";
import { createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";

import type { Booted } from "./helpers/payload.js";
import type { McpxUpstreamConfig } from "../../src/upstream/index.js";

describe("upstream tools", () => {
	let upstream: Awaited<ReturnType<typeof serveNotesUpstream>>;
	let booted: Booted;

	const upstreamNames = async (scopes: string): Promise<string[]> => {
		const { key } = await seedConnection(booted.payload, { scopes });

		return (await createMcpClient(booted, key).names()).filter((name) =>
			name.startsWith("notes"),
		);
	};

	beforeAll(async () => {
		upstream = await serveNotesUpstream();
		booted = await bootPayload({
			key: "mcpx-upstream",
			plugin: {
				tools: mcpxUpstream({
					name: "notes",
					url: upstream.url,
					access: ({ req }) => hasScope(req, "write"),
					headers: (req) => ({ "x-user": String(req.user?.id) }),
					tools: { find_notes: true, save_note: true },
				}),
			},
		});
	});

	afterAll(async () => {
		await booted.payload.destroy();
		upstream.close();
	});

	it("refuses an upstream without access at startup", () => {
		const config = { name: "crm", url: upstream.url, headers: () => ({}) };

		expect(() =>
			mcpxUpstream({ ...config, tools: {} } as unknown as McpxUpstreamConfig),
		).toThrow('Upstream "crm" needs access');
	});

	it("lists the tools where its access allows, and never contacts the upstream elsewhere", async () => {
		expect(await upstreamNames("write")).toEqual([
			"notesFindNotes",
			"notesSaveNote",
		]);
		const before = upstream.connects;

		expect(await upstreamNames("read")).toEqual([]);
		expect(upstream.connects).toBe(before);
	});

	it("calls the upstream as the connection's user, without the client's credentials", async () => {
		const { key, userId } = await seedConnection(booted.payload, {
			scopes: "write",
		});
		const result = await createMcpClient(booted, key).call("notesFindNotes", {
			query: "a",
		});

		expect(result.isError).toBe(false);
		expect(result.data).toEqual({ args: { query: "a" } });
		expect(upstream.calls.at(-1)?.headers.get("x-user")).toBe(String(userId));
		expect(upstream.calls.at(-1)?.headers.get("authorization")).toBeNull();
	});
});
