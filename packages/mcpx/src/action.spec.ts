import { InvalidConfiguration } from "payload";
import { describe, expect, it } from "vitest";

import { actionOf } from "./action.js";

const WHERE = 'Collection "posts" endpoint "POST /:id/translate"';

const withMeta = (mcpx: unknown) => ({ custom: { mcpx } });

describe("actionOf", () => {
	it("returns undefined for an endpoint without custom.mcpx", () => {
		expect(actionOf({}, WHERE)).toBeUndefined();
		expect(actionOf({ custom: { other: true } }, WHERE)).toBeUndefined();
	});

	it("accepts valid metadata", () => {
		const meta = {
			name: "translate",
			description: "Translate this document",
			requires: "read",
			fields: [{ name: "targetLocale", type: "text" }],
		};

		expect(actionOf(withMeta(meta), WHERE)).toBe(meta);
		expect(
			actionOf(withMeta({ name: "rebuild", description: "Rebuild" }), WHERE),
		).toEqual({ name: "rebuild", description: "Rebuild" });
	});

	it.each([
		["a non-object", "translate"],
		["a missing name", { description: "Translate" }],
		["a name that is not camelCase", { name: "my-action", description: "x" }],
		["a missing description", { name: "translate" }],
		["an unknown requires", { name: "a", description: "x", requires: "all" }],
		["requires publish", { name: "a", description: "x", requires: "publish" }],
		["non-array fields", { name: "a", description: "x", fields: {} }],
		[
			"access that is not a function",
			{ name: "a", description: "x", access: true },
		],
	])("rejects %s", (_, meta) => {
		expect(() => actionOf(withMeta(meta), WHERE)).toThrow(InvalidConfiguration);
	});

	it("names the operations in place of requires write", () => {
		expect(() =>
			actionOf(
				withMeta({ name: "a", description: "x", requires: "write" }),
				WHERE,
			),
		).toThrow(
			`${WHERE} has requires: "write". Use "read", "create", "update" or "delete".`,
		);
	});

	it("names the endpoint in the error", () => {
		expect(() => actionOf(withMeta({}), WHERE)).toThrow(WHERE);
	});
});
