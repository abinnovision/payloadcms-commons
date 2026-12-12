import { beforeAll, describe, expect, it } from "vitest";

import { isOwnerSession } from "./collection.js";
import { buildFixtureConfig } from "../../test/fixtures/config.js";
import { withMcpxAuth } from "../strategy.js";

import type {
	CollectionBeforeChangeHook,
	Field,
	PayloadRequest,
	SanitizedCollectionConfig,
} from "payload";

const TOKEN_FIELDS = [
	"accessHash",
	"accessExpiresAt",
	"refreshHash",
	"refreshExpiresAt",
	"lastUsedAt",
];

const named = (fields: Field[], name: string): Field | undefined =>
	fields.find((field) => "name" in field && field.name === name);

const session = (
	user: Record<string, unknown> | null,
	context: Record<string, unknown> = {},
): PayloadRequest =>
	// Payload 4's access wrapper reads `payload.config.baseAccess`.
	({ user, context, payload: { config: {} } }) as unknown as PayloadRequest;

const owner = { id: 7, collection: "users", _strategy: "local-jwt" };

describe("isOwnerSession", () => {
	it("holds for a signed-in user of the user collection", () => {
		expect(isOwnerSession(session(owner), "users")).toBe(true);
	});

	it.each([
		["a Payload API key", { ...owner, _strategy: "api-key" }],
		["an mcpx token", { ...owner, _strategy: "mcpx" }],
		[
			"a strategy that attached MCP scopes",
			withMcpxAuth(owner, { principal: "agent:1", scopes: ["read"] }),
		],
		["another collection", { ...owner, collection: "editors" }],
	])("refuses %s", (_, user) => {
		expect(isOwnerSession(session(user), "users")).toBe(false);
	});

	it("refuses a request through the MCP endpoint", () => {
		expect(isOwnerSession(session(owner, { mcpx: {} }), "users")).toBe(false);
		expect(isOwnerSession(session(null), "users")).toBe(false);
	});
});

describe("createConnectionsCollection", () => {
	let connections: SanitizedCollectionConfig;

	beforeAll(async () => {
		const config = await buildFixtureConfig({
			plugin: {
				collections: { tags: { access: { delete: true } } },
			},
		});
		const found = config.collections.find(
			(candidate) => candidate.slug === "mcpx-connections",
		);

		if (!found) {
			throw new Error("connection collection missing");
		}

		connections = found;
	});

	it("keeps the token fields optional and without a default", () => {
		const offending = TOKEN_FIELDS.filter((name) => {
			const field = named(connections.fields, name);

			return (
				field === undefined ||
				("required" in field && field.required) ||
				"defaultValue" in field
			);
		});

		expect(offending).toEqual([]);
	});

	it("uses trash, cannot be duplicated and keeps no versions", () => {
		expect(connections.trash).toBe(true);
		expect(connections.disableDuplicate).toBe(true);
		expect(connections.versions).toBeFalsy();
	});

	it("validates the scopes against the known scopes", () => {
		const field = named(connections.fields, "scopes");
		const validate =
			field && "validate" in field
				? (field.validate as (
						value: unknown,
						options: { previousValue?: unknown },
					) => string | true)
				: undefined;

		expect(validate?.("read", {})).toBe(true);
		expect(validate?.("publish delete", {})).toBe(true);
		expect(validate?.("", {})).toBe(true);
		expect(validate?.("read custom", {})).toBe("Unknown scopes: custom.");
		expect(validate?.("read custom", { previousValue: "read custom" })).toBe(
			true,
		);
	});

	describe("delete access", () => {
		// Payload 4 wraps access functions in a promise.
		const deleteAccess = async (req: PayloadRequest, data?: object) => {
			const args: unknown = { req, data };

			return await connections.access.delete(args as never);
		};

		it("allows trashing own rows of any source", async () => {
			expect(
				await deleteAccess(session(owner), {
					deletedAt: "2026-01-01T00:00:00Z",
				}),
			).toEqual({ user: { equals: 7 } });
		});

		it("allows a permanent delete of own OAuth rows only", async () => {
			expect(await deleteAccess(session(owner))).toEqual({
				and: [{ user: { equals: 7 } }, { source: { equals: "oauth" } }],
			});
		});

		it("refuses a Payload API key", async () => {
			expect(
				await deleteAccess(session({ ...owner, _strategy: "api-key" }), {
					deletedAt: "2026-01-01T00:00:00Z",
				}),
			).toBe(false);
		});
	});

	describe("beforeChange", () => {
		const run = (
			data: Record<string, unknown>,
			originalDoc: Record<string, unknown>,
		): Record<string, unknown> => {
			const hook = connections.hooks.beforeChange.at(
				-1,
			) as CollectionBeforeChangeHook;

			const args: unknown = {
				data,
				originalDoc,
				operation: "update",
			};

			return hook(args as never) as Record<string, unknown>;
		};

		const tokens = {
			accessHash: "a",
			accessExpiresAt: "x",
			refreshHash: "r",
			refreshExpiresAt: "y",
		};
		const cleared = {
			accessHash: null,
			accessExpiresAt: null,
			refreshHash: null,
			refreshExpiresAt: null,
		};

		it("drops token values an update carries", () => {
			expect(run({ name: "n", ...tokens, lastUsedAt: "z" }, {})).toEqual({
				name: "n",
			});
		});

		it("clears the tokens on trash", () => {
			expect(
				run({ deletedAt: "2026-01-01T00:00:00Z" }, { source: "oauth" }),
			).toEqual({ deletedAt: "2026-01-01T00:00:00Z", ...cleared });
		});

		it("clears the tokens on restore and resets a Payload API key row to read", () => {
			const trashed = { deletedAt: "2026-01-01T00:00:00Z" };

			expect(run({ deletedAt: null }, { ...trashed, source: "oauth" })).toEqual(
				{ deletedAt: null, ...cleared },
			);
			expect(
				run(
					{ deletedAt: null, scopes: "publish delete" },
					{ ...trashed, source: "apiKey" },
				),
			).toEqual({ deletedAt: null, ...cleared, scopes: "read" });
		});
	});
});
