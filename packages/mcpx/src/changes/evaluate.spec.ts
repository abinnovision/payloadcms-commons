import { describe, expect, it } from "vitest";

import { setProblems } from "./evaluate.js";

import type { McpxChangeOperation } from "./protocol.js";

const patch = (id: number, value: unknown = "x"): McpxChangeOperation => ({
	tool: "patchDocument",
	summary: "Patch.",
	args: {
		collection: "posts",
		id,
		locale: "en",
		patches: [{ op: "replace", path: "/title", value }],
	},
});

const create: McpxChangeOperation = {
	tool: "createDocument",
	summary: "Create.",
	args: { collection: "tags", locale: "en", data: { name: "press" } },
};

const withFile = {
	...create,
	args: { ...create.args, file: { filename: "a.png" } },
} as unknown as McpxChangeOperation;

const messages = (operations: McpxChangeOperation[]) =>
	setProblems(operations).map(({ index, message }) => [index, message]);

describe("setProblems", () => {
	it("accepts a create followed by a patch referencing it", () => {
		expect(messages([create, patch(1, { $ref: "#0/id" })])).toEqual([]);
	});

	it("refuses two ops on one document", () => {
		expect(messages([patch(1), patch(1)])).toEqual([
			[1, "Each document may appear in one operation only."],
		]);
	});

	it("refuses a forward reference and one not at a create", () => {
		expect(
			messages([patch(1, { $ref: "#1/id" }), patch(2, { $ref: "#0/id" })]),
		).toEqual([
			[
				0,
				'{"$ref":"#1/id"} must point at an earlier createDocument operation.',
			],
			[
				1,
				'{"$ref":"#0/id"} must point at an earlier createDocument operation.',
			],
		]);
	});

	it("refuses runAction next to another op", () => {
		expect(
			messages([
				create,
				{
					tool: "runAction",
					summary: "Run.",
					args: { collection: "gadgets", id: 1, action: "retitle" },
				},
			]),
		).toEqual([[1, "runAction must be the only operation of its change set."]]);
	});

	it("refuses a file and a tool that is no change tool", () => {
		expect(
			messages([
				withFile,
				{
					...patch(2),
					tool: "publishDocument",
				} as unknown as McpxChangeOperation,
			]),
		).toEqual([
			[0, "Files cannot be proposed."],
			[1, "publishDocument cannot be proposed."],
		]);
	});
});
