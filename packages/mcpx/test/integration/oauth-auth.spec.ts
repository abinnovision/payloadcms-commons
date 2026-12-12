import { payloadMajor } from "@internal/test-utils/payload-major";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleEndpoints } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	collectionEnumOf,
	createMcpClient,
	endpointGet,
	uploadPut,
} from "./helpers/mcp.js";
import {
	bootPayload,
	PIXEL,
	SERVER_URL,
	storedState,
} from "./helpers/payload.js";
import {
	grantTokenHooks,
	parseGrantToken,
} from "../../src/connections/tokens.js";
import { MCPX_CONNECTIONS_SLUG } from "../../src/index.js";
import { leaseKvSlug, leasesWith } from "../../src/leases/lease.js";
import { optionsOf } from "../../src/plugin.js";
import { verifiedUsers } from "../fixtures/security.js";

import type { Booted } from "./helpers/payload.js";
import type {
	GrantAuthorization,
	GrantUser,
} from "../../src/connections/tokens.js";
import type { McpxUser } from "../../src/types.js";
import type { AuthletClient, TokenHooks } from "authlet";
import type { CollectionConfig } from "payload";

const CACHE_KEY = "mcpx-integration-oauth-auth";
const CONNECTIONS = MCPX_CONNECTIONS_SLUG as never;
const PASSWORD = "oauth-secret";

const SCANS_DIR = join(
	tmpdir(),
	`mcpx-fixture-oauth-scans-v${String(payloadMajor())}`,
);

// An upload collection without drafts or localized fields.
const scans: CollectionConfig = {
	slug: "scans",
	upload: { staticDir: SCANS_DIR, mimeTypes: ["image/*"] },
	fields: [{ name: "alt", type: "text", required: true }],
};

const CLIENT: AuthletClient = {
	id: "https://client.example/metadata.json",
	kind: "metadata",
	host: "client.example",
	name: "Client",
	redirectUri: "https://client.example/callback",
};

interface Lease {
	url: string;
	headers: Record<string, string>;
}

/**
 * An OAuth access token authenticates the MCP endpoint as its connection's
 * user, on the connection's preset, and nothing else.
 */
describe("oauth connection auth", () => {
	let booted: Booted;
	let tokens: TokenHooks<GrantAuthorization, GrantUser>;
	let alice: McpxUser;
	let seq = 0;

	beforeAll(async () => {
		booted = await bootPayload({
			key: CACHE_KEY,
			serverURL: SERVER_URL,
			users: verifiedUsers,
			collections: [scans],
			plugin: {
				oauth: {},
				collections: {
					pages: { access: { publish: false } },
					posts: { access: { publish: false } },
					tags: { access: { update: false, delete: true } },
					scans: true,
				},
			},
		});
		tokens = grantTokenHooks(optionsOf(booted.payload), {
			payload: booted.payload,
		});
		alice = await makeUser();
	});

	afterAll(async () => {
		await booted.payload.destroy();
		await rm(SCANS_DIR, { recursive: true, force: true });
	});

	const makeUser = async (): Promise<McpxUser> => ({
		...((await booted.payload.create({
			collection: "users",
			data: {
				email: `oauth-${String(++seq)}@example.com`,
				password: PASSWORD,
				_verified: true,
			},
			disableVerificationEmail: true,
			overrideAccess: true,
		})) as unknown as McpxUser),
		collection: "users",
	});

	// Issues and redeems a connection, as authlet does on a code exchange.
	const mint = async (
		user: McpxUser,
		authorization: GrantAuthorization = { preset: "read" },
	): Promise<{ token: string; connectionId: string }> => {
		const issued = await tokens.issue({
			user: { id: String(user.id), payloadId: user.id },
			client: CLIENT,
			authorization,
			resource: `${SERVER_URL}/api/mcpx`,
			scope: undefined,
		});
		const pair = await tokens.refresh({
			refreshToken: issued!.refreshToken,
			client: { id: CLIENT.id, kind: CLIENT.kind },
			grantType: "refresh_token",
			scope: undefined,
		});

		return {
			token: pair!.accessToken,
			connectionId: parseGrantToken(pair!.accessToken)!.id,
		};
	};

	const storedConnection = async (id: string) =>
		await booted.payload.findByID({
			collection: CONNECTIONS,
			id,
			depth: 0,
			overrideAccess: true,
			showHiddenFields: true,
			disableErrors: true,
		});

	const statusOf = async (token: string): Promise<number> =>
		(await createMcpClient(booted, token).rpc("tools/list")).status;

	const send = async (
		url: string,
		args: {
			method?: string;
			cookie?: string;
			key?: string;
			body?: unknown;
		} = {},
	): Promise<{ status: number; data: Record<string, unknown> }> => {
		const response = await handleEndpoints({
			config: booted.config,
			payloadInstanceCacheKey: booted.cacheKey,
			request: new Request(url, {
				method: args.method ?? "GET",
				headers: {
					"content-type": "application/json",
					origin: SERVER_URL,
					...(args.cookie === undefined ? {} : { cookie: args.cookie }),
					...(args.key === undefined
						? {}
						: { authorization: `Bearer ${args.key}` }),
				},
				...(args.body === undefined ? {} : { body: JSON.stringify(args.body) }),
			}),
		});

		return {
			status: response.status,
			data: (await response.json()) as Record<string, unknown>,
		};
	};

	const snapshot = () =>
		storedState(booted.payload, {
			collections: ["tags", "scans", MCPX_CONNECTIONS_SLUG, "payload-kv"],
		});

	describe("the MCP endpoint", () => {
		it("lists the tools of the connection's preset", async () => {
			const read = createMcpClient(booted, (await mint(alice)).token);
			const write = createMcpClient(
				booted,
				(await mint(alice, { preset: "write" })).token,
			);
			const everything = createMcpClient(
				booted,
				(await mint(alice, { preset: "everything" })).token,
			);

			const readNames = await read.names();

			expect(readNames).toContain("findDocuments");
			expect(readNames).not.toContain("patchDocument");
			expect(readNames).not.toContain("deleteDocument");
			expect(readNames).not.toContain("echo");

			const writeNames = await write.names();

			expect(writeNames).toEqual(
				expect.arrayContaining(["findDocuments", "patchDocument"]),
			);
			expect(writeNames).not.toContain("deleteDocument");
			expect(writeNames).not.toContain("echo");

			expect(await everything.names()).toEqual(
				expect.arrayContaining(["patchDocument", "deleteDocument", "echo"]),
			);
		});

		it("lists the tools of an app preset", async () => {
			const { token } = await mint(alice, { preset: "read" });
			const tools = await createMcpClient(booted, token).list();

			expect(tools.map((tool) => tool.name)).not.toContain("patchDocument");
			expect(
				collectionEnumOf(tools.find((tool) => tool.name === "findDocuments")),
			).toEqual(["tags"]);
		});

		it("acts as the connection's user under the connection principal", async () => {
			const { token, connectionId } = await mint(alice, {
				preset: "everything",
			});
			const result = await createMcpClient(booted, token).call("echo", {
				message: "hi",
			});

			expect(result.data).toEqual({
				message: "hi",
				userId: alice.id,
				principal: `connection:${connectionId}`,
			});
		});

		it("writes nothing to the connection row for a valid token", async () => {
			const { token, connectionId } = await mint(alice);
			const before = await storedConnection(connectionId);

			expect(await statusOf(token)).toBe(200);
			expect(await storedConnection(connectionId)).toEqual(before);
		});

		it("refuses an expired access token", async () => {
			const { token, connectionId } = await mint(alice);

			await booted.payload.db.updateOne({
				collection: MCPX_CONNECTIONS_SLUG,
				id: connectionId,
				data: { accessExpiresAt: new Date(Date.now() - 1000).toISOString() },
			});

			expect(await statusOf(token)).toBe(401);
		});

		it("refuses a connection past its expiry", async () => {
			const { token, connectionId } = await mint(alice);

			await booted.payload.db.updateOne({
				collection: MCPX_CONNECTIONS_SLUG,
				id: connectionId,
				data: { expiresAt: new Date(Date.now() - 1000).toISOString() },
			});

			expect(await statusOf(token)).toBe(401);
		});

		it("refuses a trashed connection", async () => {
			const { token, connectionId } = await mint(alice);

			await booted.payload.update({
				collection: CONNECTIONS,
				id: connectionId,
				data: { deletedAt: new Date().toISOString() },
				overrideAccess: true,
			});

			expect(await statusOf(token)).toBe(401);
		});

		it("refuses a deleted connection", async () => {
			const { token, connectionId } = await mint(alice);

			await booted.payload.delete({
				collection: CONNECTIONS,
				id: connectionId,
				overrideAccess: true,
			});

			expect(await statusOf(token)).toBe(401);
		});

		it("refuses a wrong secret and keeps the connection", async () => {
			const { token, connectionId } = await mint(alice);
			const before = await storedConnection(connectionId);
			const forged = `${token.slice(0, -4)}AAAA`;

			expect(forged).not.toBe(token);
			expect(await statusOf(forged)).toBe(401);
			expect(await storedConnection(connectionId)).toEqual(before);
		});

		it("refuses a token of an unverified or locked out user", async () => {
			const carol = await makeUser();
			const dave = await makeUser();
			const unverified = await mint(carol);
			const locked = await mint(dave);

			await booted.payload.db.updateOne({
				collection: "users",
				id: carol.id,
				data: { _verified: false },
			});
			// `lockUntil` denies update access to every caller, so the row is set directly.
			await booted.payload.db.updateOne({
				collection: "users",
				id: dave.id,
				data: {
					lockUntil: new Date(Date.now() + 3_600_000).toISOString(),
					loginAttempts: 5,
				},
			});

			expect(await statusOf(unverified.token)).toBe(401);
			expect(await statusOf(locked.token)).toBe(401);
		});

		it.each([
			"mcpx_at_x",
			`mcpx_at_${"a".repeat(24)}.bad`,
			`mcpx_at_abc.${"A".repeat(43)}`,
		])("refuses the malformed token %j", async (token) => {
			expect(await statusOf(token)).toBe(401);
		});
	});

	it("authenticates nothing outside the MCP endpoints", async () => {
		const { token } = await mint(alice, { preset: "everything" });
		const me = await send(`${SERVER_URL}/api/users/me`, { key: token });
		const read = await send(`${SERVER_URL}/api/${MCPX_CONNECTIONS_SLUG}`, {
			key: token,
		});
		// What the admin and GraphQL run to resolve the caller.
		const { user } = await booted.payload.auth({
			headers: new Headers({ authorization: `Bearer ${token}` }),
		});

		expect(me).toEqual({
			status: 200,
			data: expect.objectContaining({ user: null }),
		});
		expect(read.status).toBe(403);
		expect(user).toBeNull();
	});

	describe("uploads and downloads", () => {
		const put = async (upload: Lease) =>
			(
				await uploadPut(booted, {
					url: upload.url,
					headers: {
						...upload.headers,
						"content-length": String(PIXEL.length),
					},
					body: PIXEL,
				})
			).status;

		const requestUpload = async (token: string, alt: string) =>
			(
				await createMcpClient(booted, token).call("createDocument", {
					collection: "scans",
					locale: "en",
					data: { alt },
					file: {
						filename: "scan.png",
						mimeType: "image/png",
						size: PIXEL.length,
					},
				})
			).data["upload"] as Lease;

		const scanCount = async (alt: string) =>
			(
				await booted.payload.count({
					collection: "scans" as never,
					where: { alt: { equals: alt } },
					overrideAccess: true,
				})
			).totalDocs;

		it("binds the upload lease to the connection principal", async () => {
			const { token, connectionId } = await mint(alice, { preset: "write" });
			const upload = await requestUpload(token, "Bound");
			const leases = await leasesWith(
				booted.payload,
				leaseKvSlug(booted.payload.config)!,
				[`mcpx-grant:connection:${connectionId}:`],
			);

			expect(leases).toHaveLength(1);
			expect(leases[0]!.data).toMatchObject({
				principal: `connection:${connectionId}`,
			});

			expect(await put(upload)).toBe(200);
			expect(await scanCount("Bound")).toBe(1);
		});

		it("refuses an upload after the connection is deleted", async () => {
			const { token, connectionId } = await mint(alice, { preset: "write" });
			const upload = await requestUpload(token, "Revoked");

			await booted.payload.delete({
				collection: CONNECTIONS,
				id: connectionId,
				overrideAccess: true,
			});

			const before = await snapshot();

			expect(await put(upload)).toBe(403);
			expect(await snapshot()).toEqual(before);
			expect(await scanCount("Revoked")).toBe(0);
		});

		it("serves a download until the connection is deleted", async () => {
			const scan = await booted.payload.create({
				collection: "scans" as never,
				data: { alt: "Downloaded" },
				file: {
					data: PIXEL,
					mimetype: "image/png",
					name: "downloaded.png",
					size: PIXEL.length,
				},
				overrideAccess: true,
			});
			const { token, connectionId } = await mint(alice);
			const client = createMcpClient(booted, token);
			const requestDownload = async () =>
				(
					await client.call("getDocument", {
						collection: "scans",
						id: scan.id,
						download: true,
					})
				).data["download"] as Lease;
			const fetchFile = async (download: Lease) =>
				await endpointGet(booted, download.url, download.headers);

			const served = await fetchFile(await requestDownload());

			expect(served.status).toBe(200);
			expect(Buffer.from(await served.arrayBuffer())).toEqual(PIXEL);

			const pending = await requestDownload();

			await booted.payload.delete({
				collection: CONNECTIONS,
				id: connectionId,
				overrideAccess: true,
			});

			expect((await fetchFile(pending)).status).toBe(403);
		});
	});

	describe("deletes", () => {
		it("deletes on everything, without approval", async () => {
			const { token } = await mint(alice, { preset: "everything" });
			const tag = await booted.payload.create({
				collection: "tags",
				data: { name: "Connection delete" },
				overrideAccess: true,
			});
			const result = await createMcpClient(booted, token).call(
				"deleteDocument",
				{ collection: "tags", id: tag.id },
			);

			expect(result.data).toMatchObject({ collection: "tags", id: tag.id });
			expect(
				await booted.payload.count({
					collection: "tags",
					where: { id: { equals: tag.id } },
					overrideAccess: true,
				}),
			).toEqual({ totalDocs: 0 });
		});
	});
});
