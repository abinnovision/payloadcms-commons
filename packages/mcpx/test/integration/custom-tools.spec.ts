import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { collectionEnumOf, createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";

import type { Booted } from "./helpers/payload.js";

describe("custom tools", () => {
	let booted: Booted;
	let seeded: Awaited<ReturnType<typeof seedConnection>>;
	let tagsOnly: string;

	beforeAll(async () => {
		booted = await bootPayload();
		seeded = await seedConnection(booted.payload);
		tagsOnly = (await seedConnection(booted.payload, { preset: "tags-only" }))
			.key;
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
			await seedConnection(booted.payload, { preset: "tags-which-collection" })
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
		/*
		 * The tags-only preset does not grant `whichCollection`, so the tool is
		 * absent rather than narrowed: the grant and the scope both gate it.
		 */
		expect(await createMcpClient(booted, tagsOnly).names()).not.toContain(
			"whichCollection",
		);
	});

	it("rejects an unknown argument by name", async () => {
		const result = await createMcpClient(booted, seeded.key).call("echo", {
			message: "hi",
			mesage: "typo",
		});

		expect(result.rpcError?.message ?? result.text).toMatch(/mesage/);
	});
});
