import { describe, expect, it } from "vitest";

import { listCapabilities } from "./list-capabilities.js";
import { entity, scopeFor } from "../../test/builders/env.js";
import { parseResult } from "../result.js";

import type { McpxAction } from "../action.js";
import type { McpxToolEnv } from "../types.js";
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

const scopeWith = (capabilities: unknown): McpxToolEnv => {
	const env = scopeFor(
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

	Object.assign(env.req, {
		i18n: { language: "en", fallbackLanguage: "en" },
	});
	Object.assign(env.req.payload, { db: { defaultIDType: "number" } });

	return env;
};

const entries = async (capabilities: unknown) => {
	const env = scopeWith(capabilities);
	const result = await listCapabilities.handler({
		args: undefined as never,
		env,
		req: env.req,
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
