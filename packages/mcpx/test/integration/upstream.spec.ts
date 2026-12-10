import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { mcpxUpstream } from "../../src/upstream/index.js";
import { serveNotesUpstream } from "../builders/upstream.js";
import { createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";

import type { Booted } from "./helpers/payload.js";

describe("upstream tools", () => {
	let upstream: Awaited<ReturnType<typeof serveNotesUpstream>>;
	let booted: Booted;

	const upstreamNames = async (preset: string): Promise<string[]> => {
		const { key } = await seedConnection(booted.payload, { preset });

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
					headers: (req) => ({ "x-user": String(req.user?.id) }),
					tools: { find_notes: true, save_note: true },
				}),
				presets: {
					"notes-reader": {
						label: "Notes reader",
						capabilities: { tools: { notesFindNotes: true } },
					},
				},
			},
		});
	});

	afterAll(async () => {
		await booted.payload.destroy();
		upstream.close();
	});

	it("lists what the preset grants: an app preset its tools, everything all, read none", async () => {
		expect(await upstreamNames("notes-reader")).toEqual(["notesFindNotes"]);
		expect(await upstreamNames("everything")).toEqual([
			"notesFindNotes",
			"notesSaveNote",
		]);
		const before = upstream.connects;

		expect(await upstreamNames("read")).toEqual([]);
		// A connection granted none of the tools never reaches the upstream.
		expect(upstream.connects).toBe(before);
	});

	it("calls the upstream as the connection's user, without the client's credentials", async () => {
		const { key, userId } = await seedConnection(booted.payload, {
			preset: "notes-reader",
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
