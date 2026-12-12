import { describe, expect, it } from "vitest";

import { parseDecision } from "./decide.js";

const form = (entries: [string, string][]): FormData => {
	const data = new FormData();

	for (const [name, value] of entries) {
		data.append(name, value);
	}

	return data;
};

const ALLOW: [string, string][] = [
	["consent", "sealed"],
	["allow", "true"],
];

const OFFERED = ["read", "write", "publish", "delete", "reports"];

const decide = (entries: [string, string][]) =>
	parseDecision(form(entries), OFFERED);

describe("parseDecision", () => {
	it("passes a denial through", () => {
		expect(
			decide([
				["consent", "sealed"],
				["allow", "false"],
			]),
		).toEqual({ consent: "sealed", allow: false });
	});

	it.each([
		[["read"], "read"],
		[["write"], "read write"],
		[["publish", "delete"], "read write publish delete"],
		[["read", "reports"], "read reports"],
	])("grants %j as %s and ignores other fields", (picked, scopes) => {
		expect(
			decide([
				...ALLOW,
				...picked.map((scope): [string, string] => ["scope", scope]),
				["collections.pages.write", "on"],
			]),
		).toEqual({
			consent: "sealed",
			allow: true,
			authorization: { scopes },
			scope: scopes.split(" "),
		});
	});

	it.each([
		[["read", "admin"]],
		[["read", "__proto__"]],
		[["read", "write"]],
		[["delete"]],
		[[]],
	])("refuses the scopes %j", (picked) => {
		expect(
			decide([
				...ALLOW,
				...picked.map((scope): [string, string] => ["scope", scope]),
			]),
		).toBeNull();
	});

	it("refuses a scope the server does not offer", () => {
		expect(
			parseDecision(form([...ALLOW, ["scope", "publish"]]), ["read", "write"]),
		).toBeNull();
	});

	it("refuses a missing allow and a missing consent", () => {
		expect(
			decide([
				["consent", "sealed"],
				["scope", "read"],
			]),
		).toBeNull();
		expect(
			decide([
				["allow", "true"],
				["scope", "read"],
			]),
		).toBeNull();
	});
});
