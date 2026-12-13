import { payloadMajor } from "@internal/test-utils/payload-major";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleEndpoints } from "payload";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
	collectionEnumOf,
	createMcpClient,
	endpointGet,
	mcpPost,
	uploadPut,
} from "./helpers/mcp.js";
import { bootPayload, PIXEL, storedState, USER } from "./helpers/payload.js";
import { MCPX_CONNECTIONS_SLUG } from "../../src/index.js";
import { strategyUsers } from "../fixtures/security.js";

import type { McpClient } from "./helpers/mcp.js";
import type { Booted } from "./helpers/payload.js";
import type { CollectionConfig } from "payload";

const CACHE_KEY = "mcpx-auth-strategy";

const SCANS_DIR = join(
	tmpdir(),
	`mcpx-fixture-scans-v${String(payloadMajor())}`,
);

// An upload collection without drafts or localized fields.
const scans: CollectionConfig = {
	slug: "scans",
	upload: { staticDir: SCANS_DIR, mimeTypes: ["image/*"] },
	fields: [{ name: "alt", type: "text", required: true }],
};

const OTHER = { email: "other@example.com", password: "other-secret" };

interface Upload {
	url: string;
	headers: Record<string, string>;
}

describe("scopes from a Payload auth strategy", () => {
	let booted: Booted;
	let ownerId: number | string;
	let otherId: number | string;
	let ownerCookie: string;
	let owner: McpClient;

	const bearer = (id: number | string): string => `test-${String(id)}`;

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

	const createTag = async (name: string) =>
		await booted.payload.create({
			collection: "tags",
			data: { name },
			overrideAccess: true,
		});

	const snapshot = () =>
		storedState(booted.payload, {
			collections: ["tags", "scans", MCPX_CONNECTIONS_SLUG, "payload-kv"],
		});

	beforeAll(async () => {
		booted = await bootPayload({
			key: CACHE_KEY,
			users: strategyUsers(["publish", "delete", "reports"]),
			collections: [scans],
			plugin: {
				collections: {
					pages: { access: { publish: false } },
					tags: { access: { update: false, delete: true } },
					scans: true,
				},
			},
		});

		const create = async (data: typeof USER) =>
			(
				await booted.payload.create({
					collection: "users",
					data,
					overrideAccess: true,
				})
			).id;
		const login = async (data: typeof USER) =>
			`payload-token=${String((await booted.payload.login({ collection: "users", data })).token)}`;

		ownerId = await create(USER);
		otherId = await create(OTHER);
		ownerCookie = await login(USER);
		owner = createMcpClient(booted, bearer(ownerId));
	});

	afterAll(async () => {
		await booted.payload.destroy();
		await rm(SCANS_DIR, { recursive: true, force: true });
	});

	describe("the MCP endpoint", () => {
		it("offers what both the config and the attached scopes allow", async () => {
			const tools = await owner.list();
			const names = tools.map((tool) => tool.name);

			expect(names).toEqual(
				expect.arrayContaining([
					"findDocuments",
					"patchDocument",
					"deleteDocument",
					"echo",
				]),
			);
			expect(names).not.toContain("publishDocument");
			expect(
				collectionEnumOf(tools.find((tool) => tool.name === "deleteDocument")),
			).toEqual(["tags"]);
		});

		it("acts as the strategy's user without a key", async () => {
			const result = await owner.call("echo", { message: "hi" });

			expect(result.data).toEqual({
				message: "hi",
				userId: ownerId,
				principal: `test:${String(ownerId)}`,
			});
		});

		it("refuses a strategy that attaches a connection principal", async () => {
			const error = vi
				.spyOn(booted.payload.logger, "error")
				.mockImplementation(() => undefined);
			const { status } = await createMcpClient(
				booted,
				`connection-${String(ownerId)}`,
			).rpc("tools/list");

			expect(status).toBe(401);
			expect(error).toHaveBeenCalledWith(
				expect.stringContaining('not starting with "connection:"'),
			);
			error.mockRestore();
		});

		it("limits the request to the slugs its allowlist names", async () => {
			const allowed = createMcpClient(booted, `allowed-${String(ownerId)}`);
			const tools = await allowed.list();

			expect(
				collectionEnumOf(tools.find((tool) => tool.name === "findDocuments")),
			).toEqual(["tags"]);
			expect(
				(await allowed.call("findDocuments", { collection: "pages" })).isError,
			).toBe(true);
			expect(
				(await allowed.call("findDocuments", { collection: "tags" })).isError,
			).toBeFalsy();
		});

		it("refuses an allowlist that names an unexposed slug", async () => {
			const error = vi
				.spyOn(booted.payload.logger, "error")
				.mockImplementation(() => undefined);
			const { status } = await createMcpClient(
				booted,
				`unexposed-${String(ownerId)}`,
			).rpc("tools/list");

			expect(status).toBe(401);
			expect(error).toHaveBeenCalledWith(
				expect.stringContaining(`"test:${String(ownerId)}"`),
			);
			error.mockRestore();
		});

		it("refuses a session cookie alone", async () => {
			const response = await mcpPost(booted, {
				headers: { cookie: ownerCookie },
				body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
			});

			expect(response.status).toBe(401);
			expect(response.headers.get("www-authenticate")).toBe("Bearer");
		});
	});

	describe("deletes", () => {
		it("deletes a document as the strategy's user", async () => {
			const tag = await createTag("Deleted");
			const result = await owner.call("deleteDocument", {
				collection: "tags",
				id: tag.id,
			});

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

	describe("uploads", () => {
		const put = async (upload: Upload, key?: string) =>
			(
				await uploadPut(booted, {
					url: upload.url,
					headers: {
						...upload.headers,
						"content-length": String(PIXEL.length),
						...(key === undefined ? {} : { authorization: `Bearer ${key}` }),
					},
					body: PIXEL,
				})
			).status;

		it("claims a grant only with the bearer of its principal", async () => {
			const result = await owner.call("createDocument", {
				collection: "scans",
				locale: "en",
				data: { alt: "Scanned" },
				file: {
					filename: "scan.png",
					mimeType: "image/png",
					size: PIXEL.length,
				},
			});
			const upload = result.data["upload"] as Upload;
			const before = await snapshot();

			expect(await put(upload)).toBe(403);
			expect(await put(upload, bearer(otherId))).toBe(403);
			expect(await snapshot()).toEqual(before);

			expect(await put(upload, bearer(ownerId))).toBe(200);
			expect(
				(
					await booted.payload.find({
						collection: "scans" as never,
						where: { alt: { equals: "Scanned" } },
						overrideAccess: true,
					})
				).totalDocs,
			).toBe(1);
		});

		it("serves a download grant only with the bearer of its principal", async () => {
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
			const result = await owner.call("getDocument", {
				collection: "scans",
				id: scan.id,
				download: true,
			});
			const download = result.data["download"] as Upload;
			const fetchAs = async (key?: string) =>
				await endpointGet(booted, download.url, {
					...download.headers,
					...(key === undefined ? {} : { authorization: `Bearer ${key}` }),
				});

			expect((await fetchAs()).status).toBe(403);
			expect((await fetchAs(bearer(otherId))).status).toBe(403);

			const served = await fetchAs(bearer(ownerId));

			expect(served.status).toBe(200);
			expect(Buffer.from(await served.arrayBuffer())).toEqual(PIXEL);
		});
	});

	describe("the connection collection", () => {
		const KEYS = `http://localhost/api/${MCPX_CONNECTIONS_SLUG}`;

		it("refuses every operation to a request that carries scopes", async () => {
			const row = await booted.payload.create({
				collection: MCPX_CONNECTIONS_SLUG as never,
				data: {
					user: ownerId,
					source: "apiKey",
					slot: `apiKey:${String(ownerId)}`,
					name: "owned",
					scopes: "read",
				},
				overrideAccess: true,
			});
			const key = bearer(ownerId);
			const one = `${KEYS}/${String(row.id)}`;
			const before = await snapshot();

			expect(
				(
					await send(KEYS, {
						method: "POST",
						key,
						body: { name: "minted", user: ownerId },
					})
				).status,
			).toBe(403);
			expect((await send(KEYS, { key })).status).toBe(403);
			expect((await send(one, { key })).status).toBe(403);
			expect(
				(
					await send(one, {
						method: "PATCH",
						key,
						body: { scopes: "publish delete" },
					})
				).status,
			).toBe(403);
			expect((await send(one, { method: "DELETE", key })).status).toBe(403);
			expect(await snapshot()).toEqual(before);

			expect((await send(one, { cookie: ownerCookie })).data["name"]).toBe(
				"owned",
			);
		});
	});
});
