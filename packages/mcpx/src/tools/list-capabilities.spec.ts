import { describe, expect, it } from "vitest";

import { listCapabilities } from "./list-capabilities.js";
import { entity, scopeFor } from "../../test/builders/scope.js";
import { parseResult } from "../result.js";

import type { McpxAction } from "../action.js";
import type { McpxToolScope } from "../types.js";
import type { SanitizedConfig } from "payload";

const action = (overrides: Partial<McpxAction>): McpxAction => ({
	kind: "collection",
	slug: "posts",
	name: "count",
	description: "Counts words",
	scope: "document",
	method: "get",
	requires: "read",
	fields: [],
	handler: () => Response.json({}),
	...overrides,
});

const scopeWith = (capabilities: unknown): McpxToolScope => {
	const scope = scopeFor(
		{
			collections: [entity("posts"), entity("pages")],
			actions: [action({}), action({ name: "translate", requires: "write" })],
		},
		capabilities,
		{
			collections: ["posts", "pages"].map((slug) => ({
				slug,
				labels: { singular: slug, plural: slug },
				admin: {},
			})),
		} as unknown as SanitizedConfig,
	);

	Object.assign(scope.req, {
		i18n: { language: "en", fallbackLanguage: "en" },
	});
	Object.assign(scope.req.payload, { db: { defaultIDType: "number" } });

	return scope;
};

const entries = async (capabilities: unknown) => {
	const scope = scopeWith(capabilities);
	const result = await listCapabilities.handler({
		args: undefined as never,
		scope,
		req: scope.req,
		extra: undefined as never,
	});

	return parseResult(result)["collections"] as Record<string, unknown>[];
};

describe("listCapabilities actions", () => {
	it("lists the reachable actions per entity and omits the key without any", async () => {
		const [posts, pages] = await entries({
			collections: { posts: { read: true }, pages: { read: true } },
		});

		expect(posts?.["actions"]).toEqual([
			{
				name: "count",
				scope: "document",
				method: "get",
				requires: "read",
				description: "Counts words",
			},
		]);
		expect(pages).not.toHaveProperty("actions");
	});

	it("adds the actions a wider grant reaches", async () => {
		const [posts] = await entries({
			collections: { posts: { read: true, write: true } },
		});

		expect(
			(posts?.["actions"] as { name: string }[]).map(({ name }) => name),
		).toEqual(["count", "translate"]);
	});
});
