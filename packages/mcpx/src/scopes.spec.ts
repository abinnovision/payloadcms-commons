import { describe, expect, it } from "vitest";

import {
	BUILTIN_SCOPES,
	formatScopes,
	hasScope,
	parseScopes,
} from "./scopes.js";

import type { PayloadRequest } from "payload";

const KNOWN = [...BUILTIN_SCOPES, "reports"];

describe("parseScopes", () => {
	it.each([
		["read", ["read"]],
		["write", ["write", "read"]],
		["publish", ["publish", "write", "read"]],
		["delete", ["delete", "read"]],
		["read delete reports", ["read", "delete", "reports"]],
	])("expands %j", (value, expected) => {
		const { scopes, unknown } = parseScopes(value, KNOWN);

		expect([...scopes].sort()).toEqual([...expected].sort());
		expect(unknown).toEqual([]);
	});

	it("collects unknown names apart", () => {
		const { scopes, unknown } = parseScopes(["write", "bogus"], KNOWN);

		expect([...scopes].sort()).toEqual(["read", "write"]);
		expect(unknown).toEqual(["bogus"]);
	});

	it("reads an empty or blank value as no scope", () => {
		expect(parseScopes("  ", KNOWN).scopes.size).toBe(0);
		expect(parseScopes([], KNOWN).scopes.size).toBe(0);
	});
});

describe("formatScopes", () => {
	it("puts built-in scopes first, then app scopes by name", () => {
		expect(
			formatScopes(new Set(["zeta", "delete", "reports", "read", "write"])),
		).toBe("read write delete reports zeta");
	});
});

describe("hasScope", () => {
	const reqWith = (context: object) =>
		({ context }) as unknown as PayloadRequest;

	it("reads the scopes stamped on an MCP request", () => {
		const req = reqWith({ mcpx: { scopes: new Set(["read", "reports"]) } });

		expect(hasScope(req, "reports")).toBe(true);
		expect(hasScope(req, "write")).toBe(false);
	});

	it("is false off MCP", () => {
		expect(hasScope(reqWith({}), "read")).toBe(false);
	});
});
