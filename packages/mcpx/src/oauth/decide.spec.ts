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

describe("parseDecision", () => {
	it("passes a denial through", () => {
		expect(
			parseDecision(
				form([
					["consent", "sealed"],
					["allow", "false"],
				]),
			),
		).toEqual({ consent: "sealed", allow: false });
	});

	it.each(["read", "write", "everything"])(
		"stores the preset %s and nothing else",
		(preset) => {
			expect(
				parseDecision(
					form([
						...ALLOW,
						["access", preset],
						["collections.pages.write", "on"],
					]),
				),
			).toEqual({ consent: "sealed", allow: true, authorization: { preset } });
		},
	);

	it.each(["pages-only", "admin", "__proto__", "constructor"])(
		"refuses the unknown preset %s",
		(preset) => {
			expect(parseDecision(form([...ALLOW, ["access", preset]]))).toBeNull();
		},
	);

	it("refuses a missing preset, a missing allow and a missing consent", () => {
		expect(parseDecision(form([...ALLOW]))).toBeNull();
		expect(
			parseDecision(
				form([
					["consent", "sealed"],
					["access", "read"],
				]),
			),
		).toBeNull();
		expect(
			parseDecision(
				form([
					["allow", "true"],
					["access", "read"],
				]),
			),
		).toBeNull();
	});
});
