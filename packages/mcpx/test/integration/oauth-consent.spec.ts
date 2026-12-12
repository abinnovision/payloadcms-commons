import crypto from "node:crypto";
import { handleEndpoints } from "payload";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { mcpPost } from "./helpers/mcp.js";
import { bootPayload, SERVER_URL } from "./helpers/payload.js";
import { MCPX_CONNECTIONS_SLUG } from "../../src/index.js";

import type { Booted } from "./helpers/payload.js";

const CACHE_KEY = "mcpx-integration-oauth-consent";
const PASSWORD = "oauth-secret";
const OAUTH = `${SERVER_URL}/api/mcpx/oauth`;
const REDIRECT_URI = "http://127.0.0.1:4000/callback";
const CONNECTIONS = MCPX_CONNECTIONS_SLUG as never;

type LoadConsent = (
	headers: Headers,
	consent: string,
) => Promise<null | { clientName: string }>;

// What a browser sends with a top-level form submission from the admin.
const NAVIGATION = {
	"content-type": "application/x-www-form-urlencoded",
	"sec-fetch-dest": "document",
	"sec-fetch-site": "same-origin",
	origin: new URL(SERVER_URL).origin,
};

// The headers of the browser's navigation to the consent view.
const page = (cookie?: string): Headers =>
	new Headers({
		"sec-fetch-site": "same-origin",
		...(cookie === undefined ? {} : { cookie }),
	});

/**
 * The consent view's `loadConsent` and the native form it posts to
 * `P/decide`, with a real admin session and a consent sealed by `/authorize`.
 */
describe("oauth consent", () => {
	let booted: Booted;
	let loadConsent: LoadConsent;
	let adminCookie: string;
	let customerCookie: string;

	beforeAll(async () => {
		booted = await bootPayload({
			key: CACHE_KEY,
			serverURL: SERVER_URL,
			plugin: { oauth: { secret: "s".repeat(32) } },
		});

		const { payload } = booted;
		// `views` is optional on Payload 4 only.
		const views = (await booted.config).admin.components.views as Record<
			string,
			{ Component: { serverProps: { loadConsent: LoadConsent } } }
		>;

		loadConsent = views["mcpxOAuthConsent"]!.Component.serverProps.loadConsent;

		await payload.create({
			collection: "users",
			data: { email: "admin@example.com", password: PASSWORD },
			overrideAccess: true,
		});
		adminCookie = await login("users", "admin@example.com");

		await payload.create({
			collection: "customers" as never,
			data: { email: "customer@example.com", password: PASSWORD },
			overrideAccess: true,
		});
		customerCookie = await login("customers", "customer@example.com");
	});

	beforeEach(async () => {
		await booted.payload.delete({
			collection: CONNECTIONS,
			where: { id: { exists: true } },
			trash: true,
			overrideAccess: true,
		});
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
		init: { method?: string; headers?: Record<string, string>; body?: string },
	): Promise<Response> =>
		handleEndpoints({
			config: booted.config,
			payloadInstanceCacheKey: booted.cacheKey,
			request: new Request(url, init),
		});

	const token = (params: Record<string, string>) =>
		send(`${OAUTH}/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams(params).toString(),
		});

	const grants = async () =>
		(
			await booted.payload.find({
				collection: CONNECTIONS,
				where: { source: { equals: "oauth" } },
				overrideAccess: true,
				depth: 0,
			})
		).docs as unknown as { id: number; scopes: string }[];

	// Registers a client and opens `/authorize` as the signed-in admin.
	const authorize = async () => {
		const registered = await send(`${OAUTH}/register`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				client_name: "Inspector",
				redirect_uris: [REDIRECT_URI],
			}),
		});
		const clientId = ((await registered.json()) as { client_id: string })
			.client_id;
		const verifier = crypto.randomBytes(32).toString("base64url");
		const response = await send(
			`${OAUTH}/authorize?${new URLSearchParams({
				response_type: "code",
				client_id: clientId,
				redirect_uri: REDIRECT_URI,
				code_challenge: crypto
					.createHash("sha256")
					.update(verifier)
					.digest("base64url"),
				code_challenge_method: "S256",
				state: "state-1",
			}).toString()}`,
			{ headers: { cookie: adminCookie, "sec-fetch-site": "same-origin" } },
		);
		const location = response.headers.get("location") ?? "";

		expect(location).toMatch(/^\/admin\/mcp\/authorize\?consent=/);

		return {
			clientId,
			verifier,
			consent: new URL(location, SERVER_URL).searchParams.get("consent")!,
		};
	};

	const decide = (
		fields: [string, string][],
		headers: Record<string, string> = {},
	) =>
		send(`${OAUTH}/decide`, {
			method: "POST",
			headers: { ...NAVIGATION, cookie: adminCookie, ...headers },
			body: new URLSearchParams(fields).toString(),
		});

	const allow = (consent: string, ...scopes: string[]): [string, string][] => [
		["consent", consent],
		["allow", "true"],
		...(scopes.length > 0 ? scopes : ["read"]).map(
			(scope): [string, string] => ["scope", scope],
		),
	];

	describe("loadConsent", () => {
		it("returns the client to the admin who started the authorization", async () => {
			const { consent } = await authorize();

			const data = await loadConsent(page(adminCookie), consent);

			expect(data).toMatchObject({
				clientName: "Inspector",
				redirectHost: "127.0.0.1:4000",
				loopback: true,
				choices: {
					publish: false,
					delete: false,
					apps: [{ name: "reports", label: "Run site reports" }],
				},
				scopes: ["read"],
			});
			expect(data).not.toHaveProperty("metadataHost");
		});

		it("returns null without a session or for another auth collection", async () => {
			const { consent } = await authorize();

			expect(await loadConsent(page(), consent)).toBeNull();
			expect(await loadConsent(page(customerCookie), consent)).toBeNull();
		});
	});

	describe("the decide endpoint", () => {
		it("runs the flow from consent to a revoked connection", async () => {
			const { clientId, verifier, consent } = await authorize();
			const decided = await decide(allow(consent));

			expect(decided.status).toBe(303);
			expect(decided.headers.get("content-security-policy")).toBeNull();

			const redirect = new URL(decided.headers.get("location")!);

			expect(redirect.origin + redirect.pathname).toBe(REDIRECT_URI);
			expect(redirect.searchParams.get("state")).toBe("state-1");

			const redeemed = await token({
				grant_type: "authorization_code",
				client_id: clientId,
				code: redirect.searchParams.get("code")!,
				code_verifier: verifier,
			});

			expect(redeemed.status).toBe(200);

			const pair = (await redeemed.json()) as {
				access_token: string;
				refresh_token: string;
			};
			const listed = await mcpPost(booted, {
				key: pair.access_token,
				body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
			});

			expect(listed.status).toBe(200);

			const refreshed = await token({
				grant_type: "refresh_token",
				client_id: clientId,
				refresh_token: pair.refresh_token,
			});

			expect(refreshed.status).toBe(200);

			const { access_token: accessToken } = (await refreshed.json()) as {
				access_token: string;
			};
			const [grant] = await grants();

			expect(grant).toMatchObject({ scopes: "read", source: "oauth" });

			await booted.payload.delete({
				collection: CONNECTIONS,
				id: grant!.id,
				overrideAccess: true,
			});

			const revoked = await mcpPost(booted, {
				key: accessToken,
				body: { jsonrpc: "2.0", id: 2, method: "tools/list" },
			});

			expect(revoked.status).toBe(401);
		});

		it("sends a denial to the client without a connection", async () => {
			const { consent } = await authorize();
			const decided = await decide([
				["consent", consent],
				["allow", "false"],
			]);

			expect(decided.status).toBe(303);
			expect(
				new URL(decided.headers.get("location")!).searchParams.get("error"),
			).toBe("access_denied");
			expect(await grants()).toEqual([]);
		});

		it("refuses a form submitted in a frame", async () => {
			const { consent } = await authorize();
			const decided = await decide(allow(consent), {
				"sec-fetch-dest": "iframe",
			});

			expect(decided.status).toBe(403);
			expect(await grants()).toEqual([]);
		});

		it("loses the session on Origin: null and ends on the expired page", async () => {
			const { consent } = await authorize();
			const decided = await decide(allow(consent), { origin: "null" });

			expect(decided.status).toBe(303);
			expect(decided.headers.get("location")).toBe(
				"/admin/mcp/authorize?error=expired",
			);
			expect(await grants()).toEqual([]);
		});

		it("creates no connection from another auth collection's session", async () => {
			const { consent } = await authorize();
			const decided = await decide(allow(consent), { cookie: customerCookie });

			expect(decided.headers.get("location")).toBe(
				"/admin/mcp/authorize?error=expired",
			);
			expect(await grants()).toEqual([]);
		});

		it("creates no connection from a Payload API key", async () => {
			const { consent } = await authorize();
			const apiKey = crypto.randomUUID();

			await booted.payload.create({
				collection: "users",
				data: {
					email: "headless@example.com",
					password: PASSWORD,
					enableAPIKey: true,
					apiKey,
				},
				overrideAccess: true,
			});

			const decided = await decide(allow(consent), {
				cookie: "",
				authorization: `users API-Key ${apiKey}`,
			});

			expect(decided.headers.get("location")).toBe(
				"/admin/mcp/authorize?error=expired",
			);
			expect(await grants()).toEqual([]);
		});

		it("ignores other fields next to the scopes", async () => {
			const { consent } = await authorize();
			const decided = await decide([
				...allow(consent),
				["collections.posts.write", "on"],
				["tools.echo", "on"],
			]);

			expect(decided.status).toBe(303);

			const [grant, ...rest] = await grants();

			expect(rest).toEqual([]);
			expect(grant).toMatchObject({ scopes: "read" });
		});

		it("stores a higher level with an app scope", async () => {
			const { consent } = await authorize();

			await decide(allow(consent, "write", "reports"));

			expect(await grants()).toEqual([
				expect.objectContaining({ scopes: "read write reports" }),
			]);
		});

		it.each([["custom"], ["read", "unknown"], ["read", "delete"]])(
			"refuses the scopes %j and creates nothing",
			async (...scopes) => {
				const { consent } = await authorize();
				const decided = await decide(allow(consent, ...scopes));

				expect(decided.status).toBe(400);
				expect(decided.headers.get("content-security-policy")).toBeNull();
				expect(await grants()).toEqual([]);
			},
		);
	});
});
