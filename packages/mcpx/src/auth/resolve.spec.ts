import { describe, expect, it, vi } from "vitest";

import {
	isValidAuthResult,
	parseAllow,
	parseBearer,
	resolveStrategyAuth,
} from "./resolve.js";
import { withMcpxAuth } from "../strategy.js";

import type { NormalizedOptions } from "../options.js";
import type { PayloadRequest } from "payload";

const headers = (authorization?: string): Headers =>
	new Headers(authorization === undefined ? {} : { authorization });

describe("parseBearer", () => {
	it("returns the token of a bearer header", () => {
		expect(parseBearer(headers("Bearer abc.def"))).toBe("abc.def");
	});

	it("accepts any casing of the scheme and surrounding whitespace", () => {
		expect(parseBearer(headers("  bearer   abc  "))).toBe("abc");
	});

	it("returns null without a header", () => {
		expect(parseBearer(headers())).toBeNull();
	});

	it("returns null for other schemes", () => {
		expect(parseBearer(headers("users API-Key abc"))).toBeNull();
		expect(parseBearer(headers("Basic abc"))).toBeNull();
	});

	it("returns null for an empty token", () => {
		expect(parseBearer(headers("Bearer "))).toBeNull();
		expect(parseBearer(headers("Bearer"))).toBeNull();
	});
});

describe("isValidAuthResult", () => {
	const options = { userCollection: "users" };
	const auth = (overrides: Record<string, unknown> = {}): unknown => ({
		user: { id: 1, collection: "users" },
		principal: "my-agent:a_1-B",
		scopes: new Set<string>(),
		...overrides,
	});

	it("accepts a user of the user collection with a principal", () => {
		expect(isValidAuthResult(auth(), options)).toBe(true);
		expect(
			isValidAuthResult(
				auth({ user: { id: "a", collection: "users" } }),
				options,
			),
		).toBe(true);
	});

	it("refuses a user without an id", () => {
		expect(
			isValidAuthResult(auth({ user: { collection: "users" } }), options),
		).toBe(false);
	});

	it("refuses a user of another collection", () => {
		expect(
			isValidAuthResult(
				auth({ user: { id: 1, collection: "editors" } }),
				options,
			),
		).toBe(false);
		expect(isValidAuthResult(auth({ user: { id: 1 } }), options)).toBe(false);
	});

	it("refuses a result that is not an object", () => {
		expect(isValidAuthResult(undefined, options)).toBe(false);
		expect(isValidAuthResult(null, options)).toBe(false);
		expect(isValidAuthResult("user", options)).toBe(false);
	});

	it.each([
		undefined,
		"42",
		"agent",
		"Agent:1",
		"agent:",
		"agent:1:2",
		"agent:1 ",
	])("refuses the principal %j", (principal) => {
		expect(isValidAuthResult(auth({ principal }), options)).toBe(false);
	});
});

describe("resolveStrategyAuth", () => {
	const strategyOptions = {
		userCollection: "users",
		scopes: { reports: { label: "Reports" } },
	} as unknown as NormalizedOptions;

	it("refuses and logs a strategy principal reserved for connections", () => {
		const error = vi.fn();
		const req = {
			user: withMcpxAuth(
				{ id: 1, collection: "users" },
				{ principal: "connection:1", scopes: ["read"] },
			),
			payload: { logger: { error } },
		} as unknown as PayloadRequest;

		expect(resolveStrategyAuth(req, strategyOptions)).toBeNull();
		expect(error).toHaveBeenCalledOnce();
	});

	it("refuses and logs scopes that name no scope the server knows", () => {
		const error = vi.fn();
		const req = {
			user: withMcpxAuth(
				{ id: 1, collection: "users" },
				{ principal: "agent:1", scopes: ["bogus"] },
			),
			payload: { logger: { error } },
		} as unknown as PayloadRequest;

		expect(resolveStrategyAuth(req, strategyOptions)).toBeNull();
		expect(error).toHaveBeenCalledOnce();
	});

	it("expands the known scopes and drops unknown ones", () => {
		const req = {
			user: withMcpxAuth(
				{ id: 1, collection: "users" },
				{ principal: "agent:1", scopes: ["publish", "reports", "bogus"] },
			),
		} as unknown as PayloadRequest;

		expect([
			...(resolveStrategyAuth(req, strategyOptions)?.scopes ?? []),
		]).toEqual(["publish", "write", "read", "reports"]);
	});
});

describe("parseAllow", () => {
	const exposure = {
		collections: [{ slug: "pages" }, { slug: "posts" }],
		globals: [{ slug: "settings" }],
	} as unknown as NormalizedOptions;

	it("copies an allowlist of exposed slugs", () => {
		const allow = { collections: ["pages"], globals: [] };

		expect(parseAllow(allow, exposure)).toEqual(allow);
		expect(parseAllow({}, exposure)).toEqual({});
	});

	it.each([
		{ collections: ["notes"] },
		{ globals: ["pages"] },
		{ collections: "pages" },
		{ collection: ["pages"] },
		null,
	])("refuses %j", (allow) => {
		expect(parseAllow(allow, exposure)).toBeNull();
	});
});
