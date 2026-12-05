import { flattenAllFields } from "payload";
import { describe, expect, it } from "vitest";

import { describeSchema } from "./describe-schema.js";
import { entity, scopeFor } from "../../test/builders/scope.js";
import { toolInputSchema } from "../define-tool.js";
import { parseResult } from "../result.js";

import type { McpxAction } from "../action.js";
import type { McpxToolScope } from "../types.js";
import type { SanitizedConfig } from "payload";

const translate: McpxAction = {
	kind: "collection",
	slug: "posts",
	name: "translate",
	description: "Translate",
	scope: "document",
	method: "post",
	requires: "write",
	fields: flattenAllFields({
		fields: [{ name: "target", type: "text", required: true }],
	}),
	handler: () => Response.json({}),
};

const scopeWith = (
	capabilities: unknown,
	actions: McpxAction[] = [translate],
): McpxToolScope => {
	const scope = scopeFor(
		{ collections: [entity("posts")], actions },
		capabilities,
		{ collections: [{ slug: "posts" }] } as unknown as SanitizedConfig,
	);

	Object.assign(scope.req, {
		i18n: { language: "en", fallbackLanguage: "en" },
	});

	return scope;
};

const WRITER = { collections: { posts: { read: true, write: true } } };
const READER = { collections: { posts: { read: true } } };

const call = async (scope: McpxToolScope, args: Record<string, unknown>) =>
	await describeSchema.handler({
		args: args as never,
		scope,
		req: scope.req,
		extra: undefined as never,
	});

describe("describeSchema with an action", () => {
	it("takes action only where an action is reachable", () => {
		expect(
			toolInputSchema(describeSchema, scopeWith(WRITER)).shape,
		).toHaveProperty("action");
		expect(
			toolInputSchema(describeSchema, scopeWith(READER)).shape,
		).not.toHaveProperty("action");
		expect(
			toolInputSchema(describeSchema, scopeWith(WRITER, [])).shape,
		).not.toHaveProperty("action");
	});

	it("describes the action's fields", async () => {
		const result = await call(scopeWith(WRITER), {
			collection: "posts",
			action: "translate",
		});

		expect(parseResult(result)).toEqual({
			collection: "posts",
			action: "translate",
			scope: "document",
			fields: [{ path: "/target", type: "text", required: true }],
		});
	});

	it("refuses paths or expand next to action", async () => {
		const scope = scopeWith(WRITER);

		await expect(
			call(scope, { collection: "posts", action: "translate", paths: [] }),
		).rejects.toThrow('Pass "action" without "paths" or "expand".');
		await expect(
			call(scope, { collection: "posts", action: "translate", expand: true }),
		).rejects.toThrow('Pass "action" without "paths" or "expand".');
	});

	it("refuses an action the request cannot reach", async () => {
		await expect(
			call(scopeWith(READER), { collection: "posts", action: "translate" }),
		).rejects.toThrow('has no action "translate"');
	});
});
