import { describe, expect, it } from "vitest";

import { parseChangeSet } from "./protocol.js";

const VALID = {
	version: 1,
	title: "Create Tag; update Post #12",
	agent: { title: "Tag the post", source: { kind: "email", ref: "<a@b>" } },
	operations: [
		{
			tool: "createDocument",
			summary: "Create the tag.",
			args: { collection: "tags", locale: "en", data: { name: "press" } },
		},
		{
			tool: "patchDocument",
			summary: "Add the tag.",
			args: {
				collection: "posts",
				id: 12,
				locale: "en",
				patches: [{ op: "replace", path: "/tags", value: [{ $ref: "#0/id" }] }],
				expectedUpdatedAt: "2026-12-19T09:14:02.000Z",
			},
		},
	],
	origin: {
		user: { collection: "users", id: 1 },
		scopes: ["read", "propose"],
		locale: "en",
		fallbackLocale: null,
		proposedAt: "2026-12-19T09:15:00.000Z",
		context: { emailId: "email-42" },
	},
};

describe("parseChangeSet", () => {
	it("returns a valid v1 set", () => {
		expect(parseChangeSet(VALID)).toEqual(VALID);
	});

	it("names the invalid path in its message", () => {
		expect(() => parseChangeSet({ ...VALID, version: 2 })).toThrow(
			/^\[payloadcms-mcpx\] Invalid change set: [\s\S]*at version/,
		);
	});

	it.each([
		["an unknown version", { ...VALID, version: 2 }],
		["oversized agent text", { ...VALID, agent: { title: "x".repeat(201) } }],
		[
			"a missing summary",
			{
				...VALID,
				operations: [{ ...VALID.operations[0], summary: undefined }],
			},
		],
		[
			"a bad $ref",
			{
				...VALID,
				operations: [
					{
						...VALID.operations[0],
						args: { collection: "tags", data: { name: { $ref: "#x" } } },
					},
				],
			},
		],
		[
			"a tool that is no change tool",
			{
				...VALID,
				operations: [{ ...VALID.operations[0], tool: "publishDocument" }],
			},
		],
	])("rejects %s", (_, value) => {
		expect(() => parseChangeSet(value)).toThrow(/Invalid change set/);
	});
});
