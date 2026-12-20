import { APIError } from "payload";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { runAction } from "./run-action.js";
import { entity, scopeFor } from "../../test/builders/env.js";
import { toolInputSchema } from "../define-tool.js";
import { parseResult } from "../result.js";

import type { McpxAction } from "../action.js";
import type { McpxBuiltinEnv } from "../types.js";

// The entity access check runs against a real config in the integration specs.
vi.mock("../access.js", () => ({
	allowsDocument: () => Promise.resolve(true),
}));

const action = (overrides: Partial<McpxAction>): McpxAction => ({
	kind: "collection",
	slug: "posts",
	name: "run",
	description: "Runs it",
	scope: "collection",
	method: "post",
	requires: "update",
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

const scopeWith = (scopes: string[]): McpxBuiltinEnv =>
	scopeFor(
		{
			collections: [entity("posts"), entity("pages", { delete: true })],
			globals: [entity("settings")],
			actions: ACTIONS,
		},
		scopes,
	);

const call = (env: McpxBuiltinEnv, args: Record<string, unknown>) =>
	runAction.handler({
		args: args as never,
		env,
		req: env.req,
		extra: undefined as never,
	});

const WRITER = ["write"];

describe("runAction", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("is enabled only where an action is reachable", () => {
		expect(runAction.available(scopeWith(WRITER))).toBe(true);
		expect(runAction.available(scopeWith(["read"]))).toBe(true);
		expect(runAction.available(scopeWith([]))).toBe(false);
		expect(
			runAction.available(scopeFor({ collections: [entity("posts")] }, WRITER)),
		).toBe(false);
	});

	it("narrows the entity and action enums to what the request reaches", () => {
		const reader = toolInputSchema(runAction, scopeWith(["read"]));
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
		const env = scopeWith(WRITER);

		await expect(
			call(env, { collection: "posts", action: "translate" }),
		).rejects.toThrow('"id" is required');
		await expect(
			call(env, { collection: "posts", action: "count", id: 1 }),
		).rejects.toThrow('"id" must be omitted');
		await expect(
			call(env, { global: "settings", action: "rebuild", id: 1 }),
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
			code: "invalid",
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
