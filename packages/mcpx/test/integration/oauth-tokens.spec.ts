import { isDeepStrictEqual } from "node:util";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { bootPayload, SERVER_URL } from "./helpers/payload.js";
import {
	grantTokenHooks,
	hashGrantSecret,
	parseGrantToken,
} from "../../src/connections/tokens.js";
import { MCPX_CONNECTIONS_SLUG } from "../../src/index.js";
import { leaseKvSlug, leasesWith } from "../../src/leases/lease.js";
import { optionsOf } from "../../src/plugin.js";

import type {
	GrantAuthorization,
	GrantUser,
} from "../../src/connections/tokens.js";
import type { McpxUser } from "../../src/types.js";
import type { AuthletClient, TokenHooks } from "authlet";
import type { Payload } from "payload";

const CACHE_KEY = "mcpx-integration-oauth-tokens";
const CONNECTIONS = MCPX_CONNECTIONS_SLUG as never;
const USED = "mcpx-refresh-used:";
const MINUTE = 60_000;

const CLIENT: AuthletClient = {
	id: "https://client.example/metadata.json",
	kind: "metadata",
	host: "client.example",
	name: "Client",
	redirectUri: "https://client.example/callback",
};
const REFRESH_CLIENT = { id: CLIENT.id, kind: CLIENT.kind };

/**
 * An OAuth connection is redeemable once per refresh token; a reused one is
 * taken as stolen and revokes the connection.
 */
describe("grantTokenHooks", () => {
	let payload: Payload;
	let tokens: TokenHooks<GrantAuthorization, GrantUser>;
	let alice: McpxUser;
	let seq = 0;

	beforeAll(async () => {
		({ payload } = await bootPayload({
			key: CACHE_KEY,
			serverURL: SERVER_URL,
			plugin: { oauth: {} },
		}));
		tokens = grantTokenHooks(optionsOf(payload), { payload });
		alice = await makeUser();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await payload.destroy();
	});

	const makeUser = async (): Promise<McpxUser> => ({
		...((await payload.create({
			collection: "users",
			data: { email: `user-${String(++seq)}@example.com`, password: "secret" },
			overrideAccess: true,
		})) as unknown as McpxUser),
		collection: "users",
	});

	const issue = async (user: McpxUser = alice): Promise<string> => {
		const issued = await tokens.issue({
			user: { id: String(user.id), payloadId: user.id },
			client: CLIENT,
			authorization: { preset: "read" },
			resource: `${SERVER_URL}/api/mcpx`,
			scope: undefined,
		});

		return issued!.refreshToken;
	};

	const refresh = (
		refreshToken: string,
		client: { id: string; kind: "metadata" | "registered" } = REFRESH_CLIENT,
	) =>
		tokens.refresh({
			refreshToken,
			client,
			grantType: "refresh_token",
			scope: undefined,
		});

	const idOf = (token: string): string => parseGrantToken(token)!.id;

	const stored = async (
		token: string,
	): Promise<null | Record<string, unknown>> =>
		await payload.findByID({
			collection: CONNECTIONS,
			id: idOf(token),
			depth: 0,
			overrideAccess: true,
			showHiddenFields: true,
			disableErrors: true,
		});

	const storedInTrash = async (
		token: string,
	): Promise<null | Record<string, unknown>> =>
		await payload.findByID({
			collection: CONNECTIONS,
			id: idOf(token),
			depth: 0,
			trash: true,
			overrideAccess: true,
			disableErrors: true,
		});

	const markerKeys = async (): Promise<string[]> =>
		(await leasesWith(payload, leaseKvSlug(payload.config)!, [USED])).map(
			(row) => row.key,
		);

	const markerOf = (token: string): string =>
		`${USED}${hashGrantSecret(parseGrantToken(token)!.secret)}`;

	// Runs the throttled purge now, so the next call within a minute skips it.
	const settlePurge = () => refresh("not-a-token");

	it("redeems a code once", async () => {
		const code = await issue();
		const pair = await refresh(code);

		expect(pair).toMatchObject({ expiresIn: 3600 });
		expect(parseGrantToken(pair!.accessToken)).toMatchObject({
			kind: "at",
			id: idOf(code),
		});
		expect(parseGrantToken(pair!.refreshToken)).toMatchObject({
			kind: "rt",
			id: idOf(code),
		});

		expect(await refresh(code)).toBeNull();
		expect(await stored(code)).toBeNull();
	});

	it("gives at most one pair to concurrent redemptions", async () => {
		const code = await issue();
		const results = await Promise.all([refresh(code), refresh(code)]);

		expect(results.filter(Boolean).length).toBeLessThanOrEqual(1);
		expect(await stored(code)).toBeNull();
	});

	it("refuses a refresh whose connection is deleted between claim and write", async () => {
		const code = await issue();
		const create = payload.db.create.bind(payload.db);

		vi.spyOn(payload.db, "create").mockImplementationOnce(async (args) => {
			await payload.delete({
				collection: CONNECTIONS,
				id: idOf(code),
				overrideAccess: true,
			});

			return await create(args);
		});

		expect(await refresh(code)).toBeNull();
		expect(await stored(code)).toBeNull();
	});

	it("records the last use and keeps an owner's preset change", async () => {
		const first = await refresh(await issue());
		const used = await stored(first!.refreshToken);

		expect(Date.parse(String(used!["lastUsedAt"]))).toBeGreaterThan(
			Date.now() - MINUTE,
		);

		await payload.update({
			collection: CONNECTIONS,
			id: idOf(first!.refreshToken),
			data: { preset: "write" },
			overrideAccess: false,
			user: alice,
		});

		const second = await refresh(first!.refreshToken);

		expect(second).not.toBeNull();
		expect(await stored(second!.refreshToken)).toMatchObject({
			preset: "write",
		});
	});

	it("revokes the connection when a rotated refresh token is reused", async () => {
		const warn = vi.spyOn(payload.logger, "warn");
		const code = await issue();
		const first = await refresh(code);
		const second = await refresh(first!.refreshToken);

		expect(second).not.toBeNull();
		expect(await refresh(first!.refreshToken)).toBeNull();
		expect(await stored(code)).toBeNull();
		expect(await refresh(second!.refreshToken)).toBeNull();

		const logged = warn.mock.calls.map(([entry]) => entry as object);

		expect(logged).toContainEqual(
			expect.objectContaining({
				connectionId: expect.toSatisfy((id) => String(id) === idOf(code)),
				clientId: CLIENT.id,
				reason: "hash",
			}),
		);
	});

	describe("revoke", () => {
		const revoke = (
			token: string,
			tokenType: "access_token" | "refresh_token" = "refresh_token",
			client = REFRESH_CLIENT,
		) => tokens.revoke!({ token, tokenType, client });

		it("trashes the connection for a live refresh token", async () => {
			const info = vi.spyOn(payload.logger, "info");
			const pair = await refresh(await issue());

			await revoke(pair!.refreshToken);

			expect(await stored(pair!.refreshToken)).toBeNull();
			expect(await storedInTrash(pair!.refreshToken)).toMatchObject({
				deletedAt: expect.any(String),
			});
			expect(await refresh(pair!.refreshToken)).toBeNull();
			expect(info).toHaveBeenCalledWith(
				expect.objectContaining({ clientId: CLIENT.id }),
			);
		});

		it("trashes the connection for its access token and clears the tokens", async () => {
			const pair = await refresh(await issue());

			await revoke(pair!.accessToken, "access_token");

			const trashed = await payload.findByID({
				collection: CONNECTIONS,
				id: idOf(pair!.accessToken),
				trash: true,
				overrideAccess: true,
				showHiddenFields: true,
			});

			expect(trashed).toMatchObject({ accessHash: null, refreshHash: null });
		});

		it("ignores tokens that are not the client's current ones", async () => {
			const code = await issue();
			const first = await refresh(code);
			const pair = await refresh(first!.refreshToken);
			const { id } = parseGrantToken(pair!.refreshToken)!;
			const before = await stored(pair!.refreshToken);
			const other = {
				id: "https://other.example/metadata.json",
				kind: "metadata" as const,
			};

			await revoke(pair!.refreshToken, "refresh_token", other);
			await revoke(pair!.accessToken, "access_token", other);
			await revoke(`mcpx_rt_${id}.${"a".repeat(43)}`);
			await revoke(pair!.refreshToken, "access_token");
			await revoke(pair!.accessToken, "refresh_token");
			await revoke(first!.refreshToken);
			await revoke("garbage", "access_token");
			await revoke(`mcpx_at_999999.${"a".repeat(43)}`, "access_token");

			expect(await stored(pair!.refreshToken)).toEqual(before);
			expect(await refresh(pair!.refreshToken)).not.toBeNull();
		});
	});

	describe("refusals that write nothing", () => {
		// The refresh result, and whether the connection and the markers kept their state.
		const refreshAndCompare = async (
			token: string,
			client = REFRESH_CLIENT,
		): Promise<{ result: unknown; unchanged: boolean }> => {
			const before = [await stored(token), await markerKeys()];
			const result = await refresh(token, client);
			const after = [await stored(token), await markerKeys()];

			return {
				result,
				unchanged: before[0] !== null && isDeepStrictEqual(before, after),
			};
		};

		it("refuses another client", async () => {
			const pair = await refresh(await issue());

			expect(
				await refreshAndCompare(pair!.refreshToken, {
					id: "https://other.example/metadata.json",
					kind: "metadata",
				}),
			).toEqual({ result: null, unchanged: true });
		});

		it("refuses an expired connection", async () => {
			const pair = await refresh(await issue());

			// The purge would delete the expired connection itself.
			await settlePurge();
			await payload.update({
				collection: CONNECTIONS,
				id: idOf(pair!.refreshToken),
				data: { expiresAt: new Date(Date.now() - MINUTE).toISOString() },
				overrideAccess: true,
			});

			expect(await refreshAndCompare(pair!.refreshToken)).toEqual({
				result: null,
				unchanged: true,
			});
		});

		it("refuses a connection whose user is locked out", async () => {
			const carol = await makeUser();
			const pair = await refresh(await issue(carol));

			// `lockUntil` denies update access to every caller, so the row is set directly.
			await payload.db.updateOne({
				collection: "users",
				id: carol.id,
				data: {
					lockUntil: new Date(Date.now() + 60 * MINUTE).toISOString(),
					loginAttempts: 5,
				},
			});

			expect(await refreshAndCompare(pair!.refreshToken)).toEqual({
				result: null,
				unchanged: true,
			});
		});
	});

	it("refuses a token whose id names no connection", async () => {
		const secret = parseGrantToken(await issue())!.secret;

		for (const id of ["12abc", "999999"]) {
			// eslint-disable-next-line no-await-in-loop
			expect(await refresh(`mcpx_rt_${id}.${secret}`)).toBeNull();
		}
	});

	it("throws on a database error and keeps the token usable", async () => {
		const token = await issue();

		await settlePurge();
		vi.spyOn(payload, "findByID").mockRejectedValueOnce(new Error("db down"));

		await expect(refresh(token)).rejects.toThrow("db down");
		expect(await refresh(token)).not.toBeNull();
	});

	it("refuses all hooks before onInit", async () => {
		const early = grantTokenHooks(optionsOf(payload), {});

		expect(
			await early.issue({
				user: { id: String(alice.id), payloadId: alice.id },
				client: CLIENT,
				authorization: { preset: "read" },
				resource: `${SERVER_URL}/api/mcpx`,
				scope: undefined,
			}),
		).toBeNull();
		expect(
			await early.refresh({
				refreshToken: await issue(),
				client: REFRESH_CLIENT,
				grantType: "authorization_code",
				scope: undefined,
			}),
		).toBeNull();
		await expect(
			early.revoke!({
				token: await issue(),
				tokenType: "refresh_token",
				client: REFRESH_CLIENT,
			}),
		).resolves.toBeUndefined();
	});

	it("purges expired and trashed OAuth connections and markers, and no other row", async () => {
		// Past any purge earlier tests ran, so the throttle lets the first one through.
		const start = Date.now() + 2 * MINUTE;

		vi.useFakeTimers({ toFake: ["Date"], now: start });

		// SQLite hands a deleted highest id to the next row, so a kept connection is newest.
		const unredeemed = await issue();
		const capped = await refresh(await issue());
		const keptCode = await issue();
		const kept = await refresh(keptCode);

		await payload.update({
			collection: CONNECTIONS,
			id: idOf(capped!.refreshToken),
			data: { expiresAt: new Date(start + 8 * MINUTE).toISOString() },
			overrideAccess: true,
		});

		const trashed = await refresh(await issue());

		await payload.update({
			collection: CONNECTIONS,
			id: idOf(trashed!.refreshToken),
			data: { deletedAt: new Date(start).toISOString() },
			overrideAccess: true,
		});

		// A Payload API key row its owner let expire: trash keeps its slot.
		const expiredKey = await payload.create({
			collection: CONNECTIONS,
			data: {
				user: alice.id,
				source: "apiKey",
				slot: `apiKey:${String(alice.id)}`,
				name: "Payload API key",
				preset: "read",
				expiresAt: new Date(start - MINUTE).toISOString(),
			},
			overrideAccess: true,
		});

		vi.setSystemTime(start + 5 * MINUTE);

		const rotated = await refresh(kept!.refreshToken);

		vi.setSystemTime(start + 11 * MINUTE);

		const late = await issue();

		expect(await stored(unredeemed)).toBeNull();
		expect(await stored(capped!.refreshToken)).toBeNull();
		expect(await stored(rotated!.refreshToken)).not.toBeNull();
		expect(await stored(late)).not.toBeNull();
		expect(await storedInTrash(trashed!.refreshToken)).toBeNull();
		expect(
			await payload.findByID({
				collection: CONNECTIONS,
				id: expiredKey.id,
				overrideAccess: true,
				disableErrors: true,
			}),
		).not.toBeNull();

		const markers = await markerKeys();

		expect(markers).not.toContain(markerOf(keptCode));
		expect(markers).toContain(markerOf(kept!.refreshToken));

		vi.setSystemTime(start + 22 * MINUTE);

		expect(await refresh(rotated!.refreshToken)).not.toBeNull();
		expect(await stored(late)).toBeNull();
		expect(await markerKeys()).not.toContain(markerOf(kept!.refreshToken));
	});
});
