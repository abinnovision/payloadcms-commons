import { InvalidConfiguration } from "payload";
import { describe, expect, it } from "vitest";

import { collectActions } from "./collect.js";
import { entity } from "../../test/builders/env.js";

import type { McpxActionMeta } from "../action.js";
import type { Endpoint, Field, SanitizedConfig } from "payload";

const handler = (): Response => Response.json({});

const endpoint = (
	path: string,
	method: Endpoint["method"],
	mcpx: unknown,
): Endpoint => ({ path, method, handler, custom: { mcpx } });

// Enough of a sanitized config for collecting and sanitizing DB-free fields.
const configWith = (
	endpoints: {
		posts?: Endpoint[] | false;
		settings?: Endpoint[] | false;
		hidden?: Endpoint[];
		root?: Endpoint[];
	} = {},
): SanitizedConfig =>
	({
		collections: [
			{ slug: "posts", endpoints: endpoints.posts ?? [] },
			{ slug: "hidden", endpoints: endpoints.hidden ?? [] },
		],
		globals: [{ slug: "settings", endpoints: endpoints.settings ?? [] }],
		endpoints: endpoints.root ?? [],
	}) as unknown as SanitizedConfig;

const options = (actionsEnabled = true) => ({
	actionsEnabled,
	collections: [entity("posts")],
	globals: [entity("settings")],
});

const meta = (overrides: Partial<McpxActionMeta> = {}): McpxActionMeta => ({
	name: "run",
	description: "Runs it",
	...overrides,
});

const collect = (config: SanitizedConfig, enabled = true) =>
	collectActions(config, options(enabled));

describe("collectActions", () => {
	it("infers the scope from the entity and the path", async () => {
		const { actions } = await collect(
			configWith({
				posts: [
					endpoint("/translate-all", "post", meta({ name: "translateAll" })),
					endpoint("/:id/translate", "post", meta({ name: "translate" })),
				],
				settings: [endpoint("/rebuild", "post", meta({ name: "rebuild" }))],
			}),
		);

		expect(
			actions.map(({ kind, slug, name, scope }) => ({
				kind,
				slug,
				name,
				scope,
			})),
		).toEqual([
			{
				kind: "collection",
				slug: "posts",
				name: "translateAll",
				scope: "collection",
			},
			{
				kind: "collection",
				slug: "posts",
				name: "translate",
				scope: "document",
			},
			{ kind: "global", slug: "settings", name: "rebuild", scope: "global" },
		]);
	});

	it("defaults requires to update for every method, GET included", async () => {
		const { actions } = await collect(
			configWith({
				posts: [
					endpoint("/a", "get", meta({ name: "a" })),
					endpoint("/b", "post", meta({ name: "b" })),
					endpoint("/c", "delete", meta({ name: "c", requires: "read" })),
				],
			}),
		);

		expect(actions.map(({ method, requires }) => [method, requires])).toEqual([
			["get", "update"],
			["post", "update"],
			["delete", "read"],
		]);
	});

	it("skips unannotated endpoints, unexposed entities and endpoints: false", async () => {
		const { actions } = await collect(
			configWith({
				posts: false,
				settings: false,
				hidden: [endpoint("/x", "post", meta())],
			}),
		);
		const plain = await collect(
			configWith({ posts: [{ path: "/x", method: "post", handler }] }),
		);

		expect(actions).toEqual([]);
		expect(plain.actions).toEqual([]);
	});

	it("collects nothing while actions is off, with one note", async () => {
		const result = await collect(
			configWith({
				posts: [endpoint("/a", "post", meta({ name: "a" }))],
				settings: [endpoint("/b", "post", meta({ name: "b" }))],
				hidden: [endpoint("/c", "post", meta({ name: "c" }))],
			}),
			false,
		);
		const none = await collect(configWith(), false);

		expect(result.actions).toEqual([]);
		expect(result.notes).toEqual([
			"2 annotated endpoints are ignored. Set actions: true to expose them through runAction.",
		]);
		expect(none.notes).toEqual([]);
	});

	it("notes each collected action", async () => {
		const { notes } = await collect(
			configWith({ posts: [endpoint("/:id/go", "post", meta())] }),
		);

		expect(notes).toEqual([
			'Action "run" on collection "posts": document, POST, requires update.',
		]);
	});

	it("sanitizes and flattens the fields, with validators", async () => {
		const { actions } = await collect(
			configWith({
				posts: [
					endpoint(
						"/go",
						"post",
						meta({
							fields: [
								{ name: "target", type: "text", required: true },
								{
									name: "options",
									type: "group",
									fields: [{ name: "dryRun", type: "checkbox" }],
								},
							],
						}),
					),
				],
			}),
		);
		const [target, group] = actions[0]!.fields;

		expect(target).toMatchObject({ name: "target", type: "text" });
		expect(typeof (target as { validate?: unknown }).validate).toBe("function");
		expect(group).toMatchObject({
			name: "options",
			type: "group",
			flattenedFields: [{ name: "dryRun", type: "checkbox" }],
		});
	});

	it("reuses the sanitized fields on a second call", async () => {
		const fields: Field[] = [{ name: "target", type: "text" }];
		const config = configWith({
			posts: [endpoint("/go", "post", meta({ fields }))],
		});

		const first = await collect(config);
		const second = await collect(config);

		expect(second.actions[0]!.fields).toBe(first.actions[0]!.fields);
	});

	it.each<[string, Parameters<typeof configWith>[0]]>([
		["a disallowed method", { posts: [endpoint("/x", "head", meta())] }],
		["another path param", { posts: [endpoint("/:slug/x", "post", meta())] }],
		["a wildcard", { posts: [endpoint("/x/*", "post", meta())] }],
		["an :id on a global", { settings: [endpoint("/:id/x", "post", meta())] }],
		[
			"a duplicate name",
			{
				posts: [endpoint("/a", "post", meta()), endpoint("/b", "post", meta())],
			},
		],
		[
			"an invalid name",
			{ posts: [endpoint("/a", "post", meta({ name: "a-b" }))] },
		],
		[
			"requires delete on a global",
			{ settings: [endpoint("/a", "post", meta({ requires: "delete" }))] },
		],
		[
			"requires create on a global",
			{ settings: [endpoint("/a", "post", meta({ requires: "create" }))] },
		],
		[
			"requires publish",
			{
				posts: [endpoint("/a", "post", meta({ requires: "publish" as never }))],
			},
		],
	])("refuses %s", async (_, endpoints) => {
		await expect(collect(configWith(endpoints))).rejects.toThrow(
			InvalidConfiguration,
		);
	});

	it("refuses an annotated root endpoint, even while actions is off", async () => {
		await expect(
			collect(configWith({ root: [endpoint("/a", "post", meta())] }), false),
		).rejects.toThrow(InvalidConfiguration);
	});

	it.each<[string, Field]>([
		["relationship", { name: "f", type: "relationship", relationTo: "posts" }],
		["upload", { name: "f", type: "upload", relationTo: "posts" }],
		["richText", { name: "f", type: "richText" }],
		["blocks", { name: "f", type: "blocks", blocks: [] }],
		["join", { name: "f", type: "join", collection: "posts", on: "x" }],
		["point", { name: "f", type: "point" }],
		["row", { type: "row", fields: [] }],
		["localized", { name: "f", type: "text", localized: true }],
		[
			"nested relationship",
			{
				name: "f",
				type: "array",
				fields: [{ name: "g", type: "relationship", relationTo: "posts" }],
			},
		],
	])("refuses a %s field", async (_, field) => {
		await expect(
			collect(
				configWith({
					posts: [endpoint("/a", "post", meta({ fields: [field] }))],
				}),
			),
		).rejects.toThrow(InvalidConfiguration);
	});
});
