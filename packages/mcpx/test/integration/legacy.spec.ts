import { payloadMajor } from "@internal/test-utils/payload-major";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { migrate, seedLegacyKey } from "./helpers/legacy.js";
import { createMcpClient, endpointGet } from "./helpers/mcp.js";
import { bootPayload, SERVER_URL } from "./helpers/payload.js";
import { MCPX_CONNECTIONS_SLUG } from "../../src/index.js";
import { down, up } from "../../src/migrations/index.js";

import type { Booted } from "./helpers/payload.js";
import type { Payload } from "payload";

const CONNECTIONS = MCPX_CONNECTIONS_SLUG as never;
const PREVIOUS_SECRET = "mcpx-previous-secret";
const DAY = 24 * 60 * 60 * 1000;

// How Payload derives the HMAC key of a secret.
const legacyKeyOf = (secret: string): string =>
	createHash("sha256").update(secret).digest("hex").slice(0, 32);

const legacyRows = async (payload: Payload) =>
	(
		await payload.find({
			collection: CONNECTIONS,
			where: { source: { equals: "legacyKey" } },
			trash: true,
			pagination: false,
			sort: "name",
			depth: 0,
			overrideAccess: true,
		})
	).docs as unknown as {
		id: number | string;
		name: string;
		preset: string;
		deletedAt?: null | string;
	}[];

/**
 * mcpx 2.x keys keep working through 3.x once the exported migration copied
 * them into `legacyKey` connections, and only on the MCP endpoints.
 */
describe("2.x keys and the migration", () => {
	let booted: Booted;
	let payload: Payload;
	let userId: number | string;
	let keys: Record<string, string>;

	beforeAll(async () => {
		booted = await bootPayload({
			key: "mcpx-integration-legacy",
			previousSecrets: [PREVIOUS_SECRET],
			plugin: {
				collections: {
					pages: { publish: false },
					posts: { publish: false },
					tags: { write: false, delete: true },
				},
			},
		});
		({ payload } = booted);
		userId = (
			await payload.create({
				collection: "users",
				data: { email: "legacy@example.com", password: "legacy-secret" },
				overrideAccess: true,
			})
		).id;

		const seed = (
			label: string,
			capabilities: Record<string, unknown>,
			extra: { enabled?: boolean; expiresAt?: string; secret?: string } = {},
		) =>
			seedLegacyKey(payload, "mcpx-api-keys", userId, {
				label,
				capabilities,
				...extra,
			});

		keys = {
			reader: await seed("a-reader", {
				collections: { pages: { read: true } },
			}),
			writer: await seed("b-writer", {
				collections: { posts: { read: true, write: true } },
			}),
			unattended: await seed("c-unattended", {
				collections: {
					tags: { read: true, delete: true, deleteUnattended: true },
				},
			}),
			disabled: await seed(
				"d-disabled",
				{ collections: { pages: { read: true } } },
				{ enabled: false },
			),
			expired: await seed(
				"e-expired",
				{ collections: { pages: { read: true } } },
				{ expiresAt: new Date(Date.now() - DAY).toISOString() },
			),
			previous: await seed(
				"f-previous",
				{ collections: { pages: { read: true } } },
				{ secret: legacyKeyOf(PREVIOUS_SECRET) },
			),
		};
	});

	afterAll(async () => {
		await payload.destroy();
	});

	const status = async (key: string): Promise<number> =>
		(await createMcpClient(booted, key).rpc("tools/list")).status;

	it("refuses a 2.x key before the migration and asks for it once", async () => {
		const warn = vi.spyOn(payload.logger, "warn");

		try {
			expect(await status(keys["reader"]!)).toBe(401);
			expect(await status(keys["writer"]!)).toBe(401);
			expect(
				warn.mock.calls.filter(([entry]) =>
					String(entry).includes("Run the mcpx 3.0 migration"),
				),
			).toHaveLength(1);
		} finally {
			warn.mockRestore();
		}
	});

	it("copies enabled, unexpired keys on the smallest covering preset", async () => {
		const warn = vi.spyOn(payload.logger, "warn");

		try {
			await up(migrate(payload));

			expect(
				(await legacyRows(payload)).map(({ name, preset }) => [name, preset]),
			).toEqual([
				["a-reader", "read"],
				["b-writer", "write"],
				["c-unattended", "everything"],
				["f-previous", "read"],
			]);

			const changed = warn.mock.calls
				.map(([entry]) => entry as { narrowed?: string[] })
				.filter((entry) => Array.isArray(entry.narrowed));

			expect(changed).toContainEqual(
				expect.objectContaining({
					narrowed: ["collections.tags.deleteUnattended"],
				}),
			);
		} finally {
			warn.mockRestore();
		}
	});

	it("copies nothing on a second run", async () => {
		const before = await legacyRows(payload);

		await up(migrate(payload));

		expect(await legacyRows(payload)).toEqual(before);
	});

	it("serves a migrated key on MCP with one deprecation warning", async () => {
		const warn = vi.spyOn(payload.logger, "warn");

		try {
			expect(await status(keys["reader"]!)).toBe(200);
			expect(await status(keys["reader"]!)).toBe(200);
			expect(
				warn.mock.calls.filter(([entry]) =>
					String((entry as { msg?: unknown }).msg).includes(
						"stop working in mcpx 4.0",
					),
				),
			).toHaveLength(1);
		} finally {
			warn.mockRestore();
		}

		const names = await createMcpClient(booted, keys["writer"]).names();

		expect(names).toContain("patchDocument");
		expect(names).not.toContain("deleteDocument");
	});

	it("refuses disabled and expired keys, which were not copied", async () => {
		expect(await status(keys["disabled"]!)).toBe(401);
		expect(await status(keys["expired"]!)).toBe(401);
	});

	it("matches a key indexed under a previous secret only on Payload 4", async () => {
		// Payload 3 has no keyring and ignores `previousSecrets`.
		expect(await status(keys["previous"]!)).toBe(
			payloadMajor() === 4 ? 200 : 401,
		);
	});

	it("authenticates nothing outside the MCP endpoints", async () => {
		const response = await endpointGet(booted, `${SERVER_URL}/api/users/me`, {
			authorization: `Bearer ${keys["reader"]!}`,
		});
		const { user } = await payload.auth({
			headers: new Headers({ authorization: `Bearer ${keys["reader"]!}` }),
		});

		expect(((await response.json()) as { user: unknown }).user).toBeNull();
		expect(user).toBeNull();
	});

	it("keeps a trashed copy through down and up, so its key stays revoked", async () => {
		const writer = (await legacyRows(payload)).find(
			(row) => row.name === "b-writer",
		)!;

		await payload.update({
			collection: CONNECTIONS,
			id: writer.id,
			data: { deletedAt: new Date().toISOString() },
			overrideAccess: true,
		});

		await down(migrate(payload));

		expect(await legacyRows(payload)).toEqual([
			expect.objectContaining({
				name: "b-writer",
				deletedAt: expect.any(String),
			}),
		]);
		expect(await status(keys["reader"]!)).toBe(401);

		await up(migrate(payload));

		expect(
			(await legacyRows(payload)).map(({ name, deletedAt }) => [
				name,
				Boolean(deletedAt),
			]),
		).toEqual([
			["a-reader", false],
			["b-writer", true],
			["c-unattended", false],
			["f-previous", false],
		]);
		expect(await status(keys["writer"]!)).toBe(401);
		expect(await status(keys["reader"]!)).toBe(200);
	});
});
