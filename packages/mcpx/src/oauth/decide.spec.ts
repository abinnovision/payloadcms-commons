import { describe, expect, it } from "vitest";

import { parseDecision } from "./decide.js";
import { entity } from "../../test/builders/scope.js";

import type { NormalizedOptions } from "../options.js";

const options = {
	collections: [entity("pages", { publish: true })],
	globals: [],
	tools: [],
	presets: {
		"pages-only": {
			label: "Pages only",
			capabilities: { collections: { pages: { read: true } } },
		},
	},
} as unknown as NormalizedOptions;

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
				options,
				form([
					["consent", "sealed"],
					["allow", "false"],
				]),
			),
		).toEqual({ consent: "sealed", allow: false });
	});

	it.each(["read", "everything", "pages-only"])(
		"stores the preset %s and nothing else",
		(preset) => {
			expect(
				parseDecision(
					options,
					form([
						...ALLOW,
						["access", preset],
						["collections.pages.write", "on"],
					]),
				),
			).toEqual({ consent: "sealed", allow: true, authorization: { preset } });
		},
	);

	it.each(["custom", "admin", "__proto__", "constructor"])(
		"refuses the unknown preset %s",
		(preset) => {
			expect(
				parseDecision(options, form([...ALLOW, ["access", preset]])),
			).toBeNull();
		},
	);

	it("refuses a missing preset, a missing allow and a missing consent", () => {
		expect(parseDecision(options, form([...ALLOW]))).toBeNull();
		expect(
			parseDecision(
				options,
				form([
					["consent", "sealed"],
					["access", "read"],
				]),
			),
		).toBeNull();
		expect(
			parseDecision(
				options,
				form([
					["allow", "true"],
					["access", "read"],
				]),
			),
		).toBeNull();
	});
});
