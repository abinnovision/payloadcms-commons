import { inMemoryKVAdapter } from "payload";
import { describe, expect, it, vi } from "vitest";

import { buildFixtureConfig } from "../test/fixtures/config.js";

import type { Payload, SanitizedConfig } from "payload";

const SERVER_URL = "https://cms.example.com";

const slugsOf = (config: SanitizedConfig): string[] =>
	config.collections.map(({ slug }) => slug);

// `views` is optional on Payload 4 only.
const consentViewOf = (config: SanitizedConfig): unknown =>
	(config.admin.components.views as Record<string, unknown> | undefined)?.[
		"mcpxOAuthConsent"
	];

const loadConsentOf = (config: SanitizedConfig) =>
	(
		consentViewOf(config) as {
			Component: {
				serverProps: { loadConsent: (h: unknown, c: string) => unknown };
			};
		}
	).Component.serverProps.loadConsent;

const endpointsOf = (config: SanitizedConfig): string[] =>
	config.endpoints.map(({ method, path }) => `${method.toUpperCase()} ${path}`);

// `onInit` reads only the config and logger of the instance it is handed. Optional on Payload 4.
const init = (
	config: SanitizedConfig,
	logger = { info: vi.fn(), warn: vi.fn() },
): Promise<void> =>
	Promise.resolve(
		(config.onInit as SanitizedConfig["onInit"] | undefined)?.({
			config,
			logger,
		} as unknown as Payload),
	);

const fieldNames = (config: SanitizedConfig, slug: string): string[] =>
	config.collections
		.find((collection) => collection.slug === slug)!
		.fields.flatMap((field) => ("name" in field ? [field.name] : []));

describe("mcpxPlugin", () => {
	it("adds the connection collection, and the oauth endpoints by default where serverURL is set", async () => {
		const without = await buildFixtureConfig({
			serverURL: SERVER_URL,
			plugin: { oauth: false },
		});
		const withOAuth = await buildFixtureConfig({ serverURL: SERVER_URL });

		expect(slugsOf(without)).toContain("mcpx-connections");
		expect(slugsOf(withOAuth)).toEqual(slugsOf(without));
		expect(
			endpointsOf(withOAuth).filter(
				(endpoint) => !endpoint.includes("/mcpx/oauth/"),
			),
		).toEqual(endpointsOf(without));
		expect(
			endpointsOf(withOAuth).filter((endpoint) =>
				endpoint.includes("/mcpx/oauth/"),
			),
		).toEqual([
			"GET /mcpx/oauth/authorize",
			"POST /mcpx/oauth/token",
			"OPTIONS /mcpx/oauth/token",
			"POST /mcpx/oauth/register",
			"OPTIONS /mcpx/oauth/register",
			"POST /mcpx/oauth/revoke",
			"OPTIONS /mcpx/oauth/revoke",
			"GET /mcpx/oauth/jwks",
			"OPTIONS /mcpx/oauth/jwks",
			"GET /mcpx/oauth/.well-known/openid-configuration",
			"OPTIONS /mcpx/oauth/.well-known/openid-configuration",
			"GET /mcpx/oauth/.well-known/oauth-protected-resource",
			"OPTIONS /mcpx/oauth/.well-known/oauth-protected-resource",
			"POST /mcpx/oauth/decide",
		]);
	});

	it("registers the consent view with and without oauth", async () => {
		const config = await buildFixtureConfig({
			serverURL: SERVER_URL,
			plugin: { oauth: {} },
		});
		const without = await buildFixtureConfig({ plugin: {} });
		const view = consentViewOf(config);

		expect(consentViewOf(without)).toMatchObject({
			Component: { exportName: "McpxConsentView" },
		});
		expect(await loadConsentOf(without)("", "")).toBe(null);
		expect(view).toMatchObject({
			path: "/mcp/authorize",
			exact: true,
			Component: {
				path: "@abinnovision/payloadcms-mcpx/admin",
				exportName: "McpxConsentView",
				serverProps: {
					loadConsent: expect.any(Function),
					decideUrl: "/api/mcpx/oauth/decide",
				},
			},
		});
	});

	it("points the decide URL at routes.api", async () => {
		const config = await buildFixtureConfig({
			serverURL: SERVER_URL,
			routes: { api: "/cms-api" },
			plugin: { oauth: {} },
		});

		expect(consentViewOf(config)).toMatchObject({
			Component: { serverProps: { decideUrl: "/cms-api/mcpx/oauth/decide" } },
		});
	});

	it("sends /authorize to the consent view below routes.admin", async () => {
		const location = async (routes?: { admin: string }): Promise<string> => {
			const config = await buildFixtureConfig({
				serverURL: SERVER_URL,
				...(routes && { routes }),
				plugin: { oauth: { secret: "s".repeat(32) } },
			});
			const authorize = config.endpoints.find(
				({ method, path }) =>
					method === "get" && path === "/mcpx/oauth/authorize",
			)!;

			return (
				(
					await authorize.handler(
						new Request(
							`${SERVER_URL}/api/mcpx/oauth/authorize?error=x`,
						) as never,
					)
				).headers.get("location") ?? ""
			);
		};

		expect(await location()).toMatch(/^\/admin\/mcp\/authorize\?/);
		expect(await location({ admin: "/cms" })).toMatch(
			/^\/cms\/mcp\/authorize\?/,
		);
	});

	it("refuses a serverURL with a trailing slash", async () => {
		await expect(
			buildFixtureConfig({
				serverURL: "https://example.com/",
				plugin: { oauth: {} },
			}),
		).rejects.toThrow(/origin without a path/);
	});

	it("refuses an oauth secret under 32 characters", async () => {
		await expect(
			buildFixtureConfig({
				serverURL: SERVER_URL,
				plugin: { oauth: { secret: "x".repeat(31) } },
			}),
		).rejects.toThrow(/32/);
		await expect(
			buildFixtureConfig({
				serverURL: SERVER_URL,
				plugin: { oauth: { secret: "x".repeat(32) } },
			}),
		).resolves.toBeDefined();
	});

	it("serves the resource under /api when routes.api is unset", async () => {
		const config = await buildFixtureConfig({
			serverURL: SERVER_URL,
			plugin: { oauth: {} },
		});
		const metadata = config.endpoints.find(
			({ method, path }) =>
				method === "get" &&
				path === "/mcpx/oauth/.well-known/oauth-protected-resource",
		)!;
		const response = await metadata.handler(
			new Request(
				`${SERVER_URL}/api/mcpx/oauth/.well-known/oauth-protected-resource`,
			) as never,
		);

		expect(await response.json()).toMatchObject({
			resource: `${SERVER_URL}/api/mcpx`,
		});
	});

	it("refuses oauth without serverURL", async () => {
		await expect(buildFixtureConfig({ plugin: { oauth: {} } })).rejects.toThrow(
			/oauth needs serverURL/,
		);
	});

	it("refuses oauth at init without Payload's database KV", async () => {
		const config = await buildFixtureConfig({
			serverURL: SERVER_URL,
			kv: inMemoryKVAdapter(),
			plugin: { oauth: {} },
		});

		await expect(init(config)).rejects.toThrow(/database KV adapter/);
	});

	it("initializes with oauth and the database KV, or without oauth on any KV", async () => {
		await expect(
			init(
				await buildFixtureConfig({
					serverURL: SERVER_URL,
					plugin: { oauth: {} },
				}),
			),
		).resolves.toBeUndefined();
		await expect(
			init(await buildFixtureConfig({ kv: inMemoryKVAdapter() })),
		).resolves.toBeUndefined();
	});

	it.each([
		["without serverURL", {}, /oauth needs serverURL/],
		[
			"with a KV that replaces the database KV",
			{ serverURL: SERVER_URL, kv: inMemoryKVAdapter() },
			/database KV adapter/,
		],
	])(
		"leaves the oauth default off %s and warns once",
		async (_, overrides, reason) => {
			const config = await buildFixtureConfig(overrides);
			const logger = { info: vi.fn(), warn: vi.fn() };

			await init(config, logger);

			expect(endpointsOf(config).join()).not.toContain("/mcpx/oauth/");
			expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
				expect.stringMatching(reason),
			);
		},
	);

	it("adds mcpx's strategy, the connection join field and cleanup to the admin user collection only", async () => {
		const config = await buildFixtureConfig();
		const users = config.collections.find(({ slug }) => slug === "users")!;
		const join = users.fields.find(
			(field) => "name" in field && field.name === "mcpxConnections",
		);

		expect(users.auth.strategies.map(({ name }) => name)).toContain("mcpx");
		expect(join).toMatchObject({
			type: "join",
			collection: "mcpx-connections",
			on: "user",
			where: { deletedAt: { exists: false } },
			defaultLimit: 5,
			maxDepth: 1,
		});
		expect(users.hooks.beforeDelete).toHaveLength(1);
		expect(fieldNames(config, "customers")).not.toContain("mcpxConnections");
	});

	it("deletes a user's connections, trashed ones included, before the user", async () => {
		const config = await buildFixtureConfig();
		const users = config.collections.find(({ slug }) => slug === "users")!;
		const deleted = vi.fn();
		const req = { payload: { delete: deleted } };

		const args: unknown = { id: 3, req };

		await users.hooks.beforeDelete[0]!(args as never);

		expect(deleted).toHaveBeenCalledWith(
			expect.objectContaining({
				collection: "mcpx-connections",
				where: { user: { equals: 3 } },
				trash: true,
				overrideAccess: true,
				req,
			}),
		);
	});
});
