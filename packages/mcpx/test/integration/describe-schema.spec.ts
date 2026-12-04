import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";
import { reachableSchemaPaths } from "../../src/schema/describe.js";

import type { McpClient } from "./helpers/mcp.js";
import type { Booted } from "./helpers/payload.js";

interface Node {
	collection: string;
	/**
	 * Absent on an error entry and on the node-type listing.
	 */
	schemaPath?: string;
	blockType?: string;
	fields?: {
		path: string;
		type: string;
		blocks?: string[];
		maxLength?: number;
		maxRows?: number;
		minRows?: number;
		nodeOptions?: Record<string, Record<string, string[]>>;
		nodes?: string[];
	}[];
	next?: string[];
	error?: string;
	nodeProperties?: Record<string, Record<string, string>>;
}

const nodes = (data: Record<string, unknown>): Node[] =>
	(Array.isArray(data) ? data : []) as Node[];

describe("describeSchema", () => {
	let booted: Booted;
	let mcp: McpClient;

	beforeAll(async () => {
		booted = await bootPayload();
		mcp = createMcpClient(booted, (await seedConnection(booted.payload)).key);
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	it("describes the collection root without nesting blocks", async () => {
		const result = await mcp.call("describeSchema", { collection: "pages" });
		const [root] = nodes(result.data);

		expect(result.isError).toBe(false);
		expect(root?.schemaPath).toBe("");
		expect(root?.fields?.map((f) => f.path)).toEqual([
			"/title",
			"/slug",
			"/layout/color",
			"/layout/sections",
			"/meta",
			"/meta/title",
		]);
		expect(
			root?.fields?.find((f) => f.path === "/layout/sections")?.blocks,
		).toEqual(["sectionWrapper", "richText"]);
		expect(root?.next).toEqual([
			"/layout/sections/sectionWrapper",
			"/layout/sections/richText",
		]);
		expect(JSON.stringify(root)).not.toContain("identifier");
	});

	it("rejects an unknown argument by name", async () => {
		const result = await mcp.call("describeSchema", {
			collection: "pages",
			schemaPath: "/layout/sections/sectionWrapper",
		});

		expect(result.isError).toBe(true);
		expect(result.text).toMatch(/unrecognized|schemaPath/i);
	});

	it("describes a block in the context of its position", async () => {
		const result = await mcp.call("describeSchema", {
			collection: "pages",
			paths: ["/layout/sections/sectionWrapper"],
		});
		const [node] = nodes(result.data);

		expect(node?.blockType).toBe("sectionWrapper");
		expect(node?.fields?.map((f) => f.path)).toEqual([
			"/identifier",
			"/modules",
		]);
		expect(node?.fields?.find((f) => f.path === "/modules")?.blocks).toEqual([
			"hero",
			"richText",
		]);
	});

	it("expands to every reachable node", async () => {
		const result = await mcp.call("describeSchema", {
			collection: "pages",
			expand: true,
		});
		const config = await booted.config;

		/* The response carries the node-type listing too, which names no path. */
		expect(
			nodes(result.data)
				.filter((node) => node.schemaPath !== undefined)
				.map((n) => n.schemaPath),
		).toEqual(
			reachableSchemaPaths(config, { kind: "collection", slug: "pages" }).paths,
		);
	});

	it("reports an unresolvable path per node", async () => {
		const result = await mcp.call("describeSchema", {
			collection: "pages",
			paths: ["", "/layout/sections/carousel"],
		});
		const [root, bad] = nodes(result.data);

		expect(root?.fields?.length).toBeGreaterThan(0);
		expect(bad?.error).toContain("carousel");
		expect(bad?.error).toContain("sectionWrapper");
	});

	it("carries the constraints a field declares", async () => {
		const root = nodes(
			(await mcp.call("describeSchema", { collection: "posts" })).data,
		)[0];
		const at = (path: string) => root?.fields?.find((f) => f.path === path);

		expect(at("/items")).toMatchObject({
			maxRows: 4,
			minRows: 1,
			type: "array",
		});
		expect(at("/title")?.maxLength).toBe(120);
		expect(at("/summary")?.nodeOptions).toEqual({ heading: { tag: ["h4"] } });
	});

	it("drills into the fields a Lexical node carries", async () => {
		const root = nodes(
			(await mcp.call("describeSchema", { collection: "posts" })).data,
		)[0];

		expect(root?.next).toContain("/content/link");
		expect(root?.next).toContain("/content/block/callout");

		const link = nodes(
			(
				await mcp.call("describeSchema", {
					collection: "posts",
					paths: ["/content/link"],
				})
			).data,
		)[0];

		expect(link?.fields?.map((f) => f.path)).toContain("/rel");
	});

	/*
	 * The point of publishing this is that a node can be assembled from one
	 * read. Stated once for the response, because it turns on the node type and
	 * not on which field the node is written into.
	 */
	it("states what each Lexical node type has to carry, once", async () => {
		const answered = nodes(
			(await mcp.call("describeSchema", { collection: "posts" })).data,
		);
		const listing = answered.filter((node) => node.nodeProperties);

		expect(listing).toHaveLength(1);
		expect(listing[0]?.nodeProperties?.["text"]).toEqual({
			detail: "a number",
			format: "a number",
			mode: "a string",
			style: "a string",
			text: "a string",
			type: "a string",
			version: "a number",
		});
		expect(listing[0]?.nodeProperties?.["heading"]).toMatchObject({
			tag: "a string",
		});

		/* Every type a field offers is answered for. */
		const offered = answered.flatMap((node) =>
			(node.fields ?? []).flatMap((f) => f.nodes ?? []),
		);

		expect(
			offered.filter((type) => !(type in (listing[0]?.nodeProperties ?? {}))),
		).toEqual([]);
	});

	it("omits the listing where no rich text was described", async () => {
		const answered = nodes(
			(
				await mcp.call("describeSchema", {
					collection: "posts",
					paths: ["/content/link"],
				})
			).data,
		);

		expect(answered.filter((node) => node.nodeProperties)).toEqual([]);
	});
});
