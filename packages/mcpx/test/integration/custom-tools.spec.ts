import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { collectionEnumOf, createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";
import { reachAccess } from "../fixtures/config.js";

import type { Booted } from "./helpers/payload.js";

const TAGS_READER = "tags-reader@custom-tools.test";

// The tags reader reads tags alone.
const reach = reachAccess({ [TAGS_READER]: { tags: ["read"] } });

describe("custom tools", () => {
	let booted: Booted;
	let seeded: Awaited<ReturnType<typeof seedConnection>>;
	let tagsOnly: string;

	beforeAll(async () => {
		booted = await bootPayload({
			key: "mcpx-integration-custom-tools",
			plugin: {
				collections: {
					pages: { access: { ...reach("pages"), publish: false } },
					posts: { access: { ...reach("posts"), publish: false } },
					tags: { access: { update: false } },
				},
			},
		});
		seeded = await seedConnection(booted.payload);
		tagsOnly = (await seedConnection(booted.payload, { preset: "read" })).key;
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	it("registers the tool only when the preset grants it", async () => {
		const without = (await seedConnection(booted.payload, { preset: "write" }))
			.key;

		expect(await createMcpClient(booted, seeded.key).names()).toContain("echo");
		expect(await createMcpClient(booted, without).names()).not.toContain(
			"echo",
		);
		expect(await createMcpClient(booted, tagsOnly).names()).not.toContain(
			"whichCollection",
		);
	});

	it("hands the handler the acting user and the connection principal", async () => {
		const result = await createMcpClient(booted, seeded.key).call("echo", {
			message: "hi",
		});

		expect(result.isError).toBe(false);
		expect(result.data["message"]).toBe("hi");
		expect(result.data["userId"]).toBe(seeded.userId);
		expect(result.data["principal"]).toBe(
			`connection:${String(seeded.connectionId)}`,
		);
	});

	it("narrows a scope-built enum to what the key may read", async () => {
		const tagsReader = (
			await seedConnection(booted.payload, {
				preset: "read",
				user: { email: TAGS_READER },
			})
		).key;
		const full = await createMcpClient(booted, seeded.key).list();
		const narrowed = await createMcpClient(booted, tagsReader).list();

		expect(
			collectionEnumOf(full.find((tool) => tool.name === "whichCollection")),
		).toEqual(["pages", "posts", "tags"]);
		expect(
			collectionEnumOf(
				narrowed.find((tool) => tool.name === "whichCollection"),
			),
		).toEqual(["tags"]);
	});

	it("rejects an unknown argument by name", async () => {
		const result = await createMcpClient(booted, seeded.key).call("echo", {
			message: "hi",
			mesage: "typo",
		});

		expect(result.rpcError?.message ?? result.text).toMatch(/mesage/);
	});
});
