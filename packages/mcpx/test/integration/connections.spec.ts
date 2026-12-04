import { randomUUID } from "node:crypto";
import { Forbidden, handleEndpoints, NotFound } from "payload";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createMcpClient } from "./helpers/mcp.js";
import {
	bootPayload,
	seedConnection,
	SERVER_URL,
	trashConnection,
} from "./helpers/payload.js";
import { defineMcpxTool, MCPX_CONNECTIONS_SLUG } from "../../src/index.js";

import type { Booted } from "./helpers/payload.js";
import type { McpxUser } from "../../src/types.js";
import type { Payload } from "payload";

const CACHE_KEY = "mcpx-integration-connections";
const CONNECTIONS = MCPX_CONNECTIONS_SLUG as never;
const PASSWORD = "connection-secret";
const HOUR = 60 * 60 * 1000;

const TOKEN_FIELDS = [
	"accessHash",
	"accessExpiresAt",
	"refreshHash",
	"refreshExpiresAt",
] as const;

type Row = Record<string, unknown> & { id: number | string };

/**
 * Custom tool reaching for connections with the request it was called with,
 * as a tool turning itself into a wider credential would.
 */
const probeTool = defineMcpxTool({
	name: "connectionProbe",
	description: "Lists or updates connections as the caller.",
	inputSchema: { id: z.union([z.string(), z.number()]).optional() },
	handler: async ({ args, req }) => {
		const result =
			args.id === undefined
				? await req.payload.find({
						collection: CONNECTIONS,
						overrideAccess: false,
						req,
					})
				: await req.payload.update({
						collection: CONNECTIONS,
						id: args.id,
						data: { expiresAt: new Date().toISOString() },
						overrideAccess: false,
						req,
					});

		return { content: [{ type: "text", text: JSON.stringify(result) }] };
	},
});

/**
 * Connections decide what an MCP client may do as its user, so another user,
 * the client itself or a custom tool reaching one would be an escalation.
 */
describe("connections", () => {
	let booted: Booted;
	let payload: Payload;
	let seq = 0;

	beforeAll(async () => {
		booted = await bootPayload({
			key: CACHE_KEY,
			serverURL: SERVER_URL,
			plugin: {
				oauth: {},
				collections: {
					pages: { publish: false },
					posts: { publish: false },
					tags: { write: false, delete: true },
				},
				tools: [probeTool],
			},
		});
		({ payload } = booted);
	});

	afterAll(async () => {
		await payload.destroy();
	});

	const rest = async (
		method: string,
		path: string,
		headers: Record<string, string> = {},
		body?: unknown,
	): Promise<{ status: number; data: Record<string, unknown> }> => {
		const response = await handleEndpoints({
			config: booted.config,
			payloadInstanceCacheKey: booted.cacheKey,
			request: new Request(`${SERVER_URL}/api${path}`, {
				method,
				headers: { "content-type": "application/json", ...headers },
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			}),
		});

		return {
			status: response.status,
			data: (await response.json().catch(() => ({}))) as Record<
				string,
				unknown
			>,
		};
	};

	const makeUser = async (): Promise<McpxUser & { apiKey: string }> => {
		const apiKey = randomUUID();
		const user = await payload.create({
			collection: "users",
			data: {
				email: `connections-${String(++seq)}@example.com`,
				password: PASSWORD,
				enableAPIKey: true,
				apiKey,
			},
			overrideAccess: true,
		});

		return { ...(user as unknown as McpxUser), collection: "users", apiKey };
	};

	// As for a key saved before mcpx created connections on save.
	const dropConnections = async (userId: number | string): Promise<void> => {
		await payload.db.deleteMany({
			collection: MCPX_CONNECTIONS_SLUG,
			where: { user: { equals: userId } },
		});
	};

	// A session of `user` as the admin sends it.
	const sessionOf = async (user: McpxUser): Promise<Record<string, string>> => {
		const { token } = await payload.login({
			collection: "users",
			data: { email: String(user["email"]), password: PASSWORD },
		});

		return { authorization: `JWT ${String(token)}` };
	};

	const stored = async (id: number | string): Promise<null | Row> =>
		await payload.findByID({
			collection: CONNECTIONS,
			id,
			depth: 0,
			trash: true,
			overrideAccess: true,
			showHiddenFields: true,
			disableErrors: true,
		});

	const rowsOf = async (userId: number | string): Promise<Row[]> =>
		(
			await payload.find({
				collection: CONNECTIONS,
				where: { user: { equals: userId } },
				trash: true,
				depth: 0,
				pagination: false,
				overrideAccess: true,
				showHiddenFields: true,
			})
		).docs;

	const seedRow = async (
		owner: McpxUser,
		source: "legacyKey" | "oauth",
	): Promise<Row> => {
		const tag = `${source}-${String(++seq)}`;
		const later = new Date(Date.now() + HOUR).toISOString();
		const created = await payload.create({
			collection: CONNECTIONS,
			data: {
				user: owner.id,
				source,
				slot: source === "oauth" ? `oauth:${tag}` : `legacy:${tag}`,
				name: tag,
				preset: "read",
				...(source === "oauth"
					? {
							clientId: `client-${tag}`,
							accessHash: `access-${tag}`,
							accessExpiresAt: later,
							refreshHash: `refresh-${tag}`,
							refreshExpiresAt: later,
						}
					: { keyIndex: tag }),
			},
			overrideAccess: true,
		});

		return (await stored(created.id))!;
	};

	const status = async (key: string): Promise<number> =>
		(await createMcpClient(booted, key).rpc("tools/list")).status;

	describe("a Payload API key", () => {
		it("creates its row at read when the key is saved", async () => {
			const user = await payload.create({
				collection: "users",
				data: {
					email: `connections-${String(++seq)}@example.com`,
					password: PASSWORD,
				},
				overrideAccess: true,
			});

			expect(await rowsOf(user.id)).toEqual([]);

			await payload.update({
				collection: "users",
				id: user.id,
				data: { enableAPIKey: true, apiKey: randomUUID() },
				overrideAccess: true,
			});

			const [row, ...rest] = await rowsOf(user.id);

			expect(rest).toEqual([]);
			expect(row).toMatchObject({
				source: "apiKey",
				slot: `apiKey:${String(user.id)}`,
				preset: "read",
			});

			await payload.update({
				collection: "users",
				id: user.id,
				data: { apiKey: randomUUID() },
				overrideAccess: true,
			});

			expect(await rowsOf(user.id)).toEqual([row]);
		});

		it("does not revive a trashed row when the key is saved again", async () => {
			const user = await makeUser();
			const [row] = await rowsOf(user.id);

			await trashConnection(payload, row!.id);
			await payload.update({
				collection: "users",
				id: user.id,
				data: { enableAPIKey: true, apiKey: randomUUID() },
				overrideAccess: true,
			});

			const rows = await rowsOf(user.id);

			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				id: row!.id,
				deletedAt: expect.any(String),
			});
		});

		it("creates one row at read on first use", async () => {
			const user = await makeUser();
			const key = `users API-Key ${user.apiKey}`;

			await dropConnections(user.id);

			const names = await createMcpClient(booted, key).names();
			const rows = await rowsOf(user.id);

			expect(names).toContain("getDocument");
			expect(names).not.toContain("deleteDocument");
			expect(rows).toEqual([
				expect.objectContaining({
					source: "apiKey",
					slot: `apiKey:${String(user.id)}`,
					preset: "read",
				}),
			]);
		});

		it("creates exactly one row from parallel first calls", async () => {
			const user = await makeUser();
			const key = `users API-Key ${user.apiKey}`;

			await dropConnections(user.id);
			const statuses = await Promise.all(
				Array.from({ length: 10 }, () => status(key)),
			);

			expect(statuses).toEqual(Array.from({ length: 10 }, () => 200));
			expect(await rowsOf(user.id)).toHaveLength(1);
		});

		it("cannot change its own row or read connections", async () => {
			const { key, connectionId } = await seedConnection(payload, {
				preset: "read",
			});
			const headers = { authorization: key };
			const before = await stored(connectionId);

			expect(
				(
					await rest(
						"PATCH",
						`/${MCPX_CONNECTIONS_SLUG}/${String(connectionId)}`,
						headers,
						{ preset: "everything" },
					)
				).status,
			).toBe(403);
			expect(
				(await rest("GET", `/${MCPX_CONNECTIONS_SLUG}`, headers)).status,
			).toBe(403);
			expect(await stored(connectionId)).toEqual(before);
		});

		it("refuses a custom tool over MCP reading or updating connections", async () => {
			const { key, connectionId } = await seedConnection(payload);
			const client = createMcpClient(booted, key);

			expect(await client.call("connectionProbe", {})).toMatchObject({
				isError: true,
				data: { status: 403 },
			});
			expect(
				await client.call("connectionProbe", { id: connectionId }),
			).toMatchObject({ isError: true, data: { status: 403 } });
			expect((await stored(connectionId))?.["expiresAt"]).toBeNull();
		});

		it("is cut by trash, keeps REST, and comes back at read on restore", async () => {
			const user = await makeUser();
			const key = `users API-Key ${user.apiKey}`;

			expect(await status(key)).toBe(200);

			const [row] = await rowsOf(user.id);
			const path = `/${MCPX_CONNECTIONS_SLUG}/${String(row!.id)}`;
			const session = await sessionOf(user);

			await payload.update({
				collection: CONNECTIONS,
				id: row!.id,
				data: { preset: "everything" },
				overrideAccess: true,
			});

			expect(
				(
					await rest("PATCH", path, session, {
						deletedAt: new Date().toISOString(),
					})
				).status,
			).toBe(200);
			expect(await status(key)).toBe(401);
			expect(await rowsOf(user.id)).toHaveLength(1);
			expect(
				(await rest("GET", "/users/me", { authorization: key })).data["user"],
			).toMatchObject({ id: user.id });

			expect((await rest("DELETE", path, session)).status).not.toBe(200);
			expect(
				(await rest("DELETE", `${path}?trash=true`, session)).status,
			).not.toBe(200);
			expect(await stored(row!.id)).not.toBeNull();

			expect(
				(
					await rest("PATCH", `${path}?trash=true`, session, {
						deletedAt: null,
					})
				).status,
			).toBe(200);
			expect(await stored(row!.id)).toMatchObject({
				deletedAt: null,
				preset: "read",
			});
			expect(await status(key)).toBe(200);
		});

		it("refuses a row past its expiry", async () => {
			const { key, connectionId } = await seedConnection(payload);

			await payload.update({
				collection: CONNECTIONS,
				id: connectionId,
				data: { expiresAt: new Date(Date.now() - 1000).toISOString() },
				overrideAccess: true,
			});

			expect(await status(key)).toBe(401);
		});

		it("records the last use at most once an hour", async () => {
			const { key, connectionId } = await seedConnection(payload);

			expect((await stored(connectionId))?.["lastUsedAt"]).toBeFalsy();
			expect(await status(key)).toBe(200);

			const first = (await stored(connectionId))?.["lastUsedAt"];

			expect(first).toBeTruthy();
			expect(await status(key)).toBe(200);
			expect((await stored(connectionId))?.["lastUsedAt"]).toBe(first);
		});

		it("authenticates when the last use cannot be recorded", async () => {
			const { key } = await seedConnection(payload);
			const update = vi
				.spyOn(payload.db, "updateOne")
				.mockRejectedValueOnce(new Error("write failed"));
			const warn = vi.spyOn(payload.logger, "warn");

			try {
				expect(await status(key)).toBe(200);
				expect(warn).toHaveBeenCalledWith(
					expect.objectContaining({
						msg: expect.stringContaining("last use") as string,
					}),
				);
			} finally {
				update.mockRestore();
				warn.mockRestore();
			}
		});

		it("refuses a row whose preset the config does not define, warning once", async () => {
			const { key, connectionId } = await seedConnection(payload);
			const warn = vi.spyOn(payload.logger, "warn");

			await payload.db.updateOne({
				collection: MCPX_CONNECTIONS_SLUG,
				id: connectionId,
				data: { preset: "removed" },
			});

			try {
				expect(await status(key)).toBe(401);
				expect(await status(key)).toBe(401);
				expect(
					warn.mock.calls.filter(([entry]) =>
						String((entry as { msg?: unknown }).msg).includes(
							"preset the config does not define",
						),
					),
				).toHaveLength(1);
			} finally {
				warn.mockRestore();
			}
		});
	});

	describe("access", () => {
		it("lets only the owner read, update and trash a row", async () => {
			const alice = await makeUser();
			const bob = await makeUser();
			const row = await seedRow(alice, "oauth");
			const asBob = { overrideAccess: false, user: bob } as const;

			await expect(
				payload.findByID({ collection: CONNECTIONS, id: row.id, ...asBob }),
			).rejects.toThrow(NotFound);
			// Only bob's own API key row.
			expect(
				(
					await payload.find({ collection: CONNECTIONS, depth: 0, ...asBob })
				).docs.map((doc) => doc["user"]),
			).toEqual([bob.id]);
			await expect(
				payload.update({
					collection: CONNECTIONS,
					id: row.id,
					data: { preset: "everything" },
					...asBob,
				}),
			).rejects.toThrow(Forbidden);
			await expect(
				payload.update({
					collection: CONNECTIONS,
					id: row.id,
					data: { deletedAt: new Date().toISOString() },
					...asBob,
				}),
			).rejects.toThrow(Forbidden);
			expect(
				(
					await payload.update({
						collection: CONNECTIONS,
						where: { id: { equals: row.id } },
						data: { preset: "everything" },
						...asBob,
					})
				).docs,
			).toHaveLength(0);
			expect(await stored(row.id)).toEqual(row);

			const asAlice = { overrideAccess: false, user: alice } as const;

			await payload.update({
				collection: CONNECTIONS,
				id: row.id,
				data: { preset: "write" },
				...asAlice,
			});

			expect((await stored(row.id))?.["preset"]).toBe("write");
		});

		it("refuses to create a connection through the API", async () => {
			const alice = await makeUser();
			const before = await payload.count({
				collection: CONNECTIONS,
				trash: true,
				overrideAccess: true,
			});

			await expect(
				payload.create({
					collection: CONNECTIONS,
					data: {
						user: alice.id,
						source: "oauth",
						slot: "oauth:forged",
						name: "forged",
						preset: "everything",
					},
					overrideAccess: false,
					user: alice,
				}),
			).rejects.toThrow(Forbidden);
			expect(
				await payload.count({
					collection: CONNECTIONS,
					trash: true,
					overrideAccess: true,
				}),
			).toEqual(before);
		});

		it("keeps server fields on an owner REST PATCH", async () => {
			const alice = await makeUser();
			const bob = await makeUser();
			const row = await seedRow(alice, "oauth");
			const expiresAt = new Date(Date.now() + 24 * HOUR).toISOString();

			const { status: patched } = await rest(
				"PATCH",
				`/${MCPX_CONNECTIONS_SLUG}/${String(row.id)}`,
				await sessionOf(alice),
				{
					accessHash: "forged-access",
					refreshHash: "forged-refresh",
					user: bob.id,
					clientId: "forged-client",
					source: "apiKey",
					slot: `apiKey:${String(bob.id)}`,
					expiresAt,
				},
			);

			expect(patched).toBe(200);
			expect(await stored(row.id)).toEqual({
				...row,
				expiresAt,
				updatedAt: expect.any(String),
			});
		});

		it("keeps the token fields on a local update with overrideAccess", async () => {
			const row = await seedRow(await makeUser(), "oauth");

			await payload.update({
				collection: CONNECTIONS,
				id: row.id,
				data: { preset: "write", accessHash: "x", refreshHash: "y" },
				overrideAccess: true,
			});

			const after = await stored(row.id);

			expect(after?.["preset"]).toBe("write");
			expect(after?.["accessHash"]).toBe(row["accessHash"]);
			expect(after?.["refreshHash"]).toBe(row["refreshHash"]);
		});

		it("deletes OAuth rows permanently and only trashes migrated 2.x keys", async () => {
			const alice = await makeUser();
			const session = await sessionOf(alice);
			const oauth = await seedRow(alice, "oauth");
			const legacy = await seedRow(alice, "legacyKey");
			const path = (row: Row) => `/${MCPX_CONNECTIONS_SLUG}/${String(row.id)}`;

			expect((await rest("DELETE", path(oauth), session)).status).toBe(200);
			expect(await stored(oauth.id)).toBeNull();

			expect((await rest("DELETE", path(legacy), session)).status).not.toBe(
				200,
			);
			expect(await stored(legacy.id)).not.toBeNull();
			expect(
				(
					await rest("PATCH", path(legacy), session, {
						deletedAt: new Date().toISOString(),
					})
				).status,
			).toBe(200);
			expect(
				(await rest("DELETE", `${path(legacy)}?trash=true`, session)).status,
			).not.toBe(200);
			expect(await stored(legacy.id)).toMatchObject({
				deletedAt: expect.any(String),
			});
		});
	});

	it("clears OAuth tokens on trash and again on restore", async () => {
		const alice = await makeUser();
		const row = await seedRow(alice, "oauth");
		const cleared = Object.fromEntries(
			TOKEN_FIELDS.map((name) => [name, null]),
		);

		await trashConnection(payload, row.id);

		expect(await stored(row.id)).toMatchObject(cleared);

		// A refresh rotation racing the trash writes through the adapter.
		await payload.db.updateOne({
			collection: MCPX_CONNECTIONS_SLUG,
			id: row.id,
			data: { accessHash: "rotated", refreshHash: "rotated" },
		});
		await payload.update({
			collection: CONNECTIONS,
			id: row.id,
			data: { deletedAt: null },
			trash: true,
			overrideAccess: false,
			user: alice,
		});

		expect(await stored(row.id)).toMatchObject({
			deletedAt: null,
			...cleared,
		});
	});

	it("lists only untrashed rows in the user's join field, five by default", async () => {
		const alice = await makeUser();
		const rows: Row[] = [];

		await dropConnections(alice.id);

		for (let index = 0; index < 7; index += 1) {
			rows.push(await seedRow(alice, "oauth"));
		}

		await trashConnection(payload, rows[6]!.id);

		const joined = async (limit?: number) =>
			(
				(await payload.findByID({
					collection: "users",
					id: alice.id,
					depth: 1,
					overrideAccess: true,
					...(limit === undefined
						? {}
						: { joins: { mcpxConnections: { limit } } }),
				})) as unknown as {
					mcpxConnections: { docs: (Row | number | string)[] };
				}
			).mcpxConnections.docs.map((doc) =>
				typeof doc === "object" ? doc.id : doc,
			);

		expect(await joined()).toHaveLength(5);
		expect((await joined(20)).sort()).toEqual(
			rows
				.slice(0, 6)
				.map((row) => row.id)
				.sort(),
		);
	});

	it("deletes a user's connections and 2.x keys with the user", async () => {
		const alice = await makeUser();
		const key = `users API-Key ${alice.apiKey}`;

		expect(await status(key)).toBe(200);

		const [apiKeyRow] = await rowsOf(alice.id);

		await trashConnection(payload, apiKeyRow!.id);
		await seedRow(alice, "oauth");
		await payload.db.create({
			collection: "mcpx-api-keys",
			data: { user: alice.id, label: "2.x key", enabled: true },
		});

		await payload.delete({
			collection: "users",
			id: alice.id,
			overrideAccess: true,
		});

		expect(await rowsOf(alice.id)).toEqual([]);
		expect(
			await payload.count({
				collection: "mcpx-api-keys" as never,
				where: { user: { equals: alice.id } },
				overrideAccess: true,
			}),
		).toEqual({ totalDocs: 0 });
	});
});
