import { describe, expect, it } from "vitest";

import {
	BUILTIN_SCOPES,
	formatScopes,
	hasScope,
	knownScopes,
	parseScopes,
	proposalScopes,
} from "./scopes.js";

import type { PayloadRequest } from "payload";

const KNOWN = [...BUILTIN_SCOPES, "reports"];

describe("parseScopes", () => {
	it.each([
		["read", ["read"]],
		["write", ["write", "read"]],
		["publish", ["publish", "write", "read"]],
		["delete", ["delete", "read"]],
		["propose", ["propose", "read"]],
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

describe("proposalScopes", () => {
	it("adds write and delete to propose, never publish", () => {
		expect([...proposalScopes(["read", "propose"])].sort()).toEqual([
			"delete",
			"propose",
			"read",
			"write",
		]);
	});

	it("leaves scopes without propose as they are", () => {
		expect([...proposalScopes(["read", "write"])].sort()).toEqual([
			"read",
			"write",
		]);
	});
});

describe("knownScopes", () => {
	it("knows propose only where changes is set", () => {
		expect(knownScopes({ scopes: {} })).not.toContain("propose");
		expect(knownScopes({ scopes: {}, changes: {} })).toContain("propose");
	});
});
