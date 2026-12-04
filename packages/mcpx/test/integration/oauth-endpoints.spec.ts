import crypto from "node:crypto";
import { handleEndpoints } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { mcpPost } from "./helpers/mcp.js";
import { bootPayload, SERVER_URL } from "./helpers/payload.js";
import { MCPX_CONNECTIONS_SLUG, withMcpxAuth } from "../../src/index.js";
import { createMcpxAuthlet } from "../../src/oauth/authlet.js";
import { optionsOf } from "../../src/plugin.js";

import type { Booted } from "./helpers/payload.js";
import type { McpxAuthlet } from "../../src/oauth/authlet.js";
import type { CollectionConfig, Config } from "payload";

const CACHE_KEY = "mcpx-integration-oauth-endpoints";
const PASSWORD = "oauth-secret";
const SECRET = "s".repeat(32);
const OAUTH = `${SERVER_URL}/api/mcpx/oauth`;
const REDIRECT_URI = "http://127.0.0.1:4000/callback";

/*
 * Users with a Payload auth strategy keyed on a header other than
 * `Authorization`, which authlet would skip before asking for the user.
 */
const agentUsers: CollectionConfig = {
	slug: "users",
	auth: {
		strategies: [
			{
				name: "agent",
				authenticate: async ({ headers, payload }) => {
					const id = headers.get("x-agent");
					const user =
						id === null
							? null
							: await payload.findByID({
									collection: "users",
									id: Number(id),
									depth: 0,
									overrideAccess: true,
									disableErrors: true,
								});

					return {
						user: user
							? withMcpxAuth(
									{ ...user, collection: "users", _strategy: "agent" },
									{ principal: `agent:${String(user.id)}`, capabilities: {} },
								)
							: null,
					};
				},
			},
		],
	},
	fields: [],
};

const pkce = (): { verifier: string; challenge: string } => {
	const verifier = crypto.randomBytes(32).toString("base64url");

	return {
		verifier,
		challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
	};
};

/**
 * The OAuth endpoints serve authlet below the MCP endpoint, and the MCP
 * endpoint's 401 points OAuth clients at them.
 */
describe("oauth endpoints", () => {
	let booted: Booted;
	let authlet: McpxAuthlet;
	let adminId: number | string;
	let adminCookie: string;
	let customerCookie: string;

	beforeAll(async () => {
		booted = await bootPayload({
			key: CACHE_KEY,
			serverURL: SERVER_URL,
			users: agentUsers,
			plugin: { oauth: { secret: SECRET } },
		});

		const { payload } = booted;

		// The plugin's own instance is not exported; the same secret makes this one equivalent.
		authlet = createMcpxAuthlet(
			(await booted.config) as unknown as Config,
			optionsOf(payload),
			{
				payload,
			},
		);

		const admin = await payload.create({
			collection: "users",
			data: { email: "admin@example.com", password: PASSWORD },
			overrideAccess: true,
		});

		adminId = admin.id;
		adminCookie = await login("users", "admin@example.com");

		await payload.create({
			collection: "customers" as never,
			data: { email: "customer@example.com", password: PASSWORD },
			overrideAccess: true,
		});
		customerCookie = await login("customers", "customer@example.com");
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	const login = async (collection: string, email: string): Promise<string> => {
		const { token } = await booted.payload.login({
			collection: collection as never,
			data: { email, password: PASSWORD },
		});

		return `payload-token=${String(token)}`;
	};

	const send = (
		url: string,
		init: {
			method?: string;
			headers?: Record<string, string>;
			body?: string;
		} = {},
	): Promise<Response> =>
		handleEndpoints({
			config: booted.config,
			payloadInstanceCacheKey: booted.cacheKey,
			request: new Request(url, init),
		});

	const form = (path: string, params: Record<string, string>) =>
		send(`${OAUTH}${path}`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams(params).toString(),
		});

	const register = async (): Promise<string> => {
		const response = await send(`${OAUTH}/register`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				client_name: "Client",
				redirect_uris: [REDIRECT_URI],
			}),
		});

		return ((await response.json()) as { client_id: string }).client_id;
	};

	const authorizeUrl = (clientId: string, challenge: string): string =>
		`${OAUTH}/authorize?${new URLSearchParams({
			response_type: "code",
			client_id: clientId,
			redirect_uri: REDIRECT_URI,
			code_challenge: challenge,
			code_challenge_method: "S256",
			state: "state-1",
		}).toString()}`;

	const authorize = async (headers: Record<string, string> = {}) => {
		const clientId = await register();
		const { verifier, challenge } = pkce();
		const response = await send(authorizeUrl(clientId, challenge), {
			headers,
		});

		return {
			clientId,
			verifier,
			status: response.status,
			location: response.headers.get("location") ?? "",
		};
	};

	const SAME_ORIGIN = { "sec-fetch-site": "same-origin" };

	// A code from the consent form, posted the way the consent view posts it.
	const code = async (): Promise<{
		clientId: string;
		verifier: string;
		code: string;
	}> => {
		const { clientId, verifier, location } = await authorize({
			cookie: adminCookie,
			...SAME_ORIGIN,
		});
		const consent = new URL(location, SERVER_URL).searchParams.get("consent")!;
		const decided = await authlet.decide(
			new Request(`${SERVER_URL}/admin/mcp/authorize`, {
				method: "POST",
				headers: {
					cookie: adminCookie,
					...SAME_ORIGIN,
					"sec-fetch-dest": "document",
				},
			}),
			{ consent, allow: true, authorization: { preset: "read" } },
		);
		const redirect = new URL(decided.headers.get("location")!);

		return { clientId, verifier, code: redirect.searchParams.get("code")! };
	};

	const redeem = (args: { clientId: string; verifier: string; code: string }) =>
		form("/token", {
			grant_type: "authorization_code",
			client_id: args.clientId,
			code: args.code,
			code_verifier: args.verifier,
		});

	describe("the registered paths", () => {
		it("answers on each path", async () => {
			const checks: [string, string, number][] = [
				["GET", "/authorize", 302],
				["POST", "/token", 400],
				["OPTIONS", "/token", 204],
				["POST", "/register", 400],
				["OPTIONS", "/register", 204],
				["POST", "/revoke", 400],
				["OPTIONS", "/revoke", 204],
				["GET", "/jwks", 200],
				["OPTIONS", "/jwks", 204],
				["GET", "/.well-known/openid-configuration", 200],
				["OPTIONS", "/.well-known/openid-configuration", 204],
				["GET", "/.well-known/oauth-protected-resource", 200],
				["OPTIONS", "/.well-known/oauth-protected-resource", 204],
			];

			for (const [method, path, status] of checks) {
				// eslint-disable-next-line no-await-in-loop
				const response = await send(`${OAUTH}${path}`, { method });

				expect([method, path, response.status]).toEqual([method, path, status]);
			}
		});

		it("serves the metadata of the issuer and the resource", async () => {
			const as = await send(`${OAUTH}/.well-known/openid-configuration`);
			const resource = await send(
				`${OAUTH}/.well-known/oauth-protected-resource`,
			);

			expect(await as.json()).toMatchObject({
				issuer: OAUTH,
				token_endpoint: `${OAUTH}/token`,
				revocation_endpoint: `${OAUTH}/revoke`,
			});
			expect(await resource.json()).toMatchObject({
				resource: `${SERVER_URL}/api/mcpx`,
				authorization_servers: [OAUTH],
			});
		});

		it("answers a token preflight with authlet's CORS headers", async () => {
			const response = await send(`${OAUTH}/token`, {
				method: "OPTIONS",
				headers: {
					origin: "https://inspector.example",
					"access-control-request-method": "POST",
				},
			});

			expect(response.status).toBe(204);
			expect(response.headers.get("access-control-allow-origin")).toBe("*");
			expect(response.headers.get("access-control-allow-methods")).toBe(
				"POST, OPTIONS",
			);
			expect(response.headers.get("access-control-allow-headers")).toBe(
				"Authorization, Content-Type",
			);
		});

		it("registers nothing at the issuer-relative authorization server metadata", async () => {
			const path = "/mcpx/oauth/.well-known/oauth-authorization-server";

			expect(
				(await booted.config).endpoints.some(
					(endpoint) => endpoint.path === path,
				),
			).toBe(false);
			expect((await send(`${SERVER_URL}/api${path}`)).status).toBe(404);
		});
	});

	describe("the MCP endpoint", () => {
		const RESOURCE_METADATA = `resource_metadata="${OAUTH}/.well-known/oauth-protected-resource"`;

		it("challenges a request without a bearer towards the resource metadata", async () => {
			const response = await mcpPost(booted, {
				body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
			});

			expect(response.status).toBe(401);
			expect(response.headers.get("www-authenticate")).toBe(
				`Bearer ${RESOURCE_METADATA}`,
			);
			expect(await response.json()).toMatchObject({
				error: {
					code: -32001,
					message:
						"Unauthorized: a valid Payload API key or OAuth access token is required.",
				},
			});
		});

		it("marks a rejected access token as invalid", async () => {
			const response = await mcpPost(booted, {
				key: `mcpx_at_1.${"a".repeat(43)}`,
				body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
			});

			expect(response.status).toBe(401);
			expect(response.headers.get("www-authenticate")).toBe(
				`Bearer error="invalid_token", ${RESOURCE_METADATA}`,
			);
		});
	});

	describe("/authorize", () => {
		// The relative authorize URL a login Location returns to, or `null`.
		const loginReturn = (location: string): null | string =>
			location.startsWith("/admin/login?")
				? new URL(location, SERVER_URL).searchParams.get("redirect")
				: null;
		const AUTHORIZE = /^\/api\/mcpx\/oauth\/authorize\?/;

		it("sends a signed-out browser to the admin login with a relative redirect", async () => {
			const { status, location } = await authorize(SAME_ORIGIN);

			expect(status).toBe(302);
			expect(loginReturn(location)).toMatch(AUTHORIZE);
		});

		it("treats a request authenticated only by an mcpx strategy as signed out", async () => {
			const { location } = await authorize({
				"x-agent": String(adminId),
				...SAME_ORIGIN,
			});

			expect(loginReturn(location)).toMatch(AUTHORIZE);
		});

		// That the consent form then creates no connection for this session is covered with the consent view.
		it("treats a signed-in user of another auth collection as signed out", async () => {
			const { location } = await authorize({
				cookie: customerCookie,
				...SAME_ORIGIN,
			});

			expect(loginReturn(location)).toMatch(AUTHORIZE);
		});

		it("drops the admin session on a cross-site navigation", async () => {
			const { location } = await authorize({
				cookie: adminCookie,
				"sec-fetch-site": "cross-site",
			});

			expect(loginReturn(location)).toMatch(AUTHORIZE);
		});

		it("sends a same-origin admin session to the consent view", async () => {
			const { status, location } = await authorize({
				cookie: adminCookie,
				...SAME_ORIGIN,
			});

			expect(status).toBe(302);
			expect(location).toMatch(/^\/admin\/mcp\/authorize\?consent=[^&]+$/);
		});
	});

	describe("/token", () => {
		it("redeems a code once when it is redeemed twice at the same time", async () => {
			const issued = await code();
			const responses = await Promise.all([redeem(issued), redeem(issued)]);
			const statuses = responses.map((response) => response.status).sort();

			expect(statuses[1]).toBe(400);
			expect(statuses.every((status) => status < 500)).toBe(true);

			const refused = responses.find((response) => response.status === 400)!;

			expect(await refused.json()).toEqual({ error: "invalid_grant" });
		});

		it("refuses a refresh token whose connection was deleted", async () => {
			const issued = await code();
			const redeemed = await redeem(issued);

			expect(redeemed.status).toBe(200);

			const pair = (await redeemed.json()) as { refresh_token: string };

			await booted.payload.delete({
				collection: MCPX_CONNECTIONS_SLUG as never,
				where: { user: { equals: adminId } },
				overrideAccess: true,
			});

			const response = await form("/token", {
				grant_type: "refresh_token",
				client_id: issued.clientId,
				refresh_token: pair.refresh_token,
			});

			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({ error: "invalid_grant" });
		});
	});

	describe("/revoke", () => {
		it("revokes the client's refresh token, and answers 200 for an unknown one", async () => {
			const issued = await code();
			const pair = (await (await redeem(issued)).json()) as {
				refresh_token: string;
			};
			const revoke = (token: string) =>
				form("/revoke", { token, client_id: issued.clientId });

			expect((await revoke("unknown")).status).toBe(200);
			expect((await revoke(pair.refresh_token)).status).toBe(200);

			const response = await form("/token", {
				grant_type: "refresh_token",
				client_id: issued.clientId,
				refresh_token: pair.refresh_token,
			});

			expect(response.status).toBe(400);
		});
	});
});
