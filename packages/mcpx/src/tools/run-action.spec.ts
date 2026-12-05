import { APIError } from "payload";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { runAction } from "./run-action.js";
import { entity, scopeFor } from "../../test/builders/scope.js";
import { isToolEnabled, toolInputSchema } from "../define-tool.js";
import { parseResult } from "../result.js";

import type { McpxAction } from "../action.js";
import type { McpxToolScope } from "../types.js";

const action = (overrides: Partial<McpxAction>): McpxAction => ({
	kind: "collection",
	slug: "posts",
	name: "run",
	description: "Runs it",
	scope: "collection",
	method: "post",
	requires: "write",
	fields: [],
	handler: vi.fn(() => Response.json({ ran: true })),
	...overrides,
});

const ACTIONS = [
	action({ name: "translate", scope: "document" }),
	action({ name: "count", requires: "read" }),
	action({ slug: "pages", name: "purge", requires: "delete" }),
	action({
		kind: "global",
		slug: "settings",
		name: "rebuild",
		scope: "global",
	}),
];

const scopeWith = (capabilities: unknown): McpxToolScope =>
	scopeFor(
		{
			collections: [entity("posts"), entity("pages", { delete: true })],
			globals: [entity("settings")],
			actions: ACTIONS,
		},
		capabilities,
	);

const call = (scope: McpxToolScope, args: Record<string, unknown>) =>
	runAction.handler({
		args: args as never,
		scope,
		req: scope.req,
		extra: undefined as never,
	});

const WRITER = {
	collections: { posts: { read: true, write: true } },
	globals: { settings: { read: true, write: true } },
};

describe("runAction", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("is enabled only where an action is reachable", () => {
		expect(isToolEnabled(runAction, scopeWith(WRITER))).toBe(true);
		expect(
			isToolEnabled(
				runAction,
				scopeWith({ collections: { posts: { read: true } } }),
			),
		).toBe(true);
		expect(
			isToolEnabled(
				runAction,
				scopeWith({ collections: { pages: { read: true } } }),
			),
		).toBe(false);
		expect(
			isToolEnabled(
				runAction,
				scopeFor({ collections: [entity("posts")] }, WRITER),
			),
		).toBe(false);
	});

	it("narrows the entity and action enums to what the request reaches", () => {
		const reader = toolInputSchema(
			runAction,
			scopeWith({ collections: { posts: { read: true } } }),
		);
		const writer = toolInputSchema(runAction, scopeWith(WRITER));

		expect(
			reader.safeParse({ collection: "posts", action: "count" }).success,
		).toBe(true);
		expect(
			reader.safeParse({ collection: "posts", action: "translate" }).success,
		).toBe(false);
		expect(
			reader.safeParse({ global: "settings", action: "count" }).success,
		).toBe(false);
		expect(
			writer.safeParse({ global: "settings", action: "rebuild" }).success,
		).toBe(true);
		expect(
			writer.safeParse({ collection: "pages", action: "purge" }).success,
		).toBe(false);
	});

	it("refuses an action of another entity", async () => {
		await expect(
			call(scopeWith(WRITER), { global: "settings", action: "count" }),
		).rejects.toThrow(APIError);
	});

	it("refuses a document action without id, and an id elsewhere", async () => {
		const scope = scopeWith(WRITER);

		await expect(
			call(scope, { collection: "posts", action: "translate" }),
		).rejects.toThrow('"id" is required');
		await expect(
			call(scope, { collection: "posts", action: "count", id: 1 }),
		).rejects.toThrow('"id" must be omitted');
		await expect(
			call(scope, { global: "settings", action: "rebuild", id: 1 }),
		).rejects.toThrow('"id" must be omitted');
	});

	it("refuses args where the action declares no fields, without calling it", async () => {
		const result = await call(scopeWith(WRITER), {
			collection: "posts",
			action: "count",
			args: { unexpected: 1 },
		});

		expect(parseResult(result)).toEqual({
			error: "The action was not run.",
			problems: ["/unexpected: this action takes no arguments."],
		});
		expect(ACTIONS[1]!.handler).not.toHaveBeenCalled();
	});

	it("runs a collection action and returns its JSON", async () => {
		const result = await call(scopeWith(WRITER), {
			collection: "posts",
			action: "count",
		});

		expect(parseResult(result)).toEqual({ ran: true });
		expect(ACTIONS[1]!.handler).toHaveBeenCalledOnce();
	});
});
