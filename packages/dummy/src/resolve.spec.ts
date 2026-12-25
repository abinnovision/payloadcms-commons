import { describe, expect, it } from "vitest";

import { polyRef, ref } from "./ref.js";
import { applyRefs, collectRefs } from "./resolve.js";

import type { DummyRef } from "./types.js";

/* Resolves anything in the map and leaves everything else pointing forward. */
const resolver =
	(known: Record<string, string>) =>
	({ collection, key }: DummyRef): string | undefined =>
		typeof key === "string" ? known[`${collection}:${key}`] : undefined;

const KNOWN = resolver({ "authors:ada": "a1", "pages:/": "p1" });
const NONE = resolver({});

/** A minimal Lexical state carrying one link node. */
const richText = (reference: unknown): Record<string, unknown> => ({
	root: {
		type: "root",
		children: [
			{
				type: "paragraph",
				children: [
					{ type: "text", text: "see " },
					{
						type: "link",
						fields: { linkType: "internal", doc: reference, newTab: false },
						children: [{ type: "text", text: "this" }],
					},
				],
			},
		],
	},
});

describe("collectRefs", () => {
	it("finds a ref at the top level, in an array and inside a block", () => {
		const found = collectRefs({
			author: ref("authors", "ada"),
			tags: [ref("tags", "x"), ref("tags", "y")],
			layout: [{ blockType: "card", link: ref("pages", "/") }],
		});

		expect(found).toEqual([
			ref("authors", "ada"),
			ref("tags", "x"),
			ref("tags", "y"),
			ref("pages", "/"),
		]);
	});

	it("finds a ref inside a rich text link node", () => {
		expect(collectRefs(richText(polyRef("articles", "hello")))).toHaveLength(1);
	});

	it("finds nothing in data that carries no ref", () => {
		expect(collectRefs({ title: "x", rows: [{ n: 1 }] })).toEqual([]);
	});
});

describe("applyRefs", () => {
	it("substitutes a bare id for an id ref", () => {
		const { value, unresolved } = applyRefs(
			{ author: ref("authors", "ada") },
			KNOWN,
		);

		expect(value).toEqual({ author: "a1" });
		expect(unresolved).toEqual([]);
	});

	it("substitutes a relationTo pair for a polymorphic ref", () => {
		const { value } = applyRefs({ related: polyRef("pages", "/") }, KNOWN);

		expect(value).toEqual({ related: { relationTo: "pages", value: "p1" } });
	});

	it("substitutes every element of a hasMany array", () => {
		const { value } = applyRefs(
			{ refs: [ref("authors", "ada"), ref("pages", "/")] },
			KNOWN,
		);

		expect(value).toEqual({ refs: ["a1", "p1"] });
	});

	it("substitutes a ref nested two levels inside a blocks field", () => {
		const { value } = applyRefs(
			{ layout: [{ blockType: "card", link: ref("pages", "/") }] },
			KNOWN,
		);

		expect(value).toEqual({
			layout: [{ blockType: "card", link: "p1" }],
		});
	});

	it("leaves a Date alone rather than walking into it", () => {
		const when = new Date("2026-01-01");
		const { value } = applyRefs({ when }, KNOWN);

		expect(value.when).toBe(when);
	});

	it("drops the top-level field holding an unresolved ref", () => {
		const { value, unresolved } = applyRefs(
			{ slug: "/about", author: ref("authors", "ada") },
			NONE,
		);

		expect(value).toEqual({ slug: "/about" });
		expect(unresolved.map((ref) => ref.key)).toEqual(["ada"]);
	});

	it("drops only the array element whose ref is unresolved", () => {
		const { value } = applyRefs(
			{
				layout: [
					{ blockType: "callout", body: "kept" },
					{ blockType: "card", link: ref("missing", "x") },
				],
			},
			NONE,
		);

		expect(value).toEqual({
			layout: [{ blockType: "callout", body: "kept" }],
		});
	});

	it("bubbles a taint out of a nested object to the enclosing array element", () => {
		const { value } = applyRefs(
			{
				layout: [
					{
						blockType: "card",
						link: { type: "reference", reference: ref("missing", "x") },
					},
				],
			},
			NONE,
		);

		expect(value).toEqual({ layout: [] });
	});

	it("drops a whole rich text state rather than a lone link node", () => {
		const { value, unresolved } = applyRefs(
			{ slug: "/", content: richText(polyRef("articles", "hello")) },
			NONE,
		);

		expect(value).toEqual({ slug: "/" });
		expect(unresolved).toHaveLength(1);
	});

	it("keeps a rich text state whose refs all resolve", () => {
		const { value, unresolved } = applyRefs(
			{ content: richText(polyRef("pages", "/")) },
			KNOWN,
		);
		const content = value.content as Record<string, Record<string, unknown[]>>;
		const paragraph = content["root"]?.["children"]?.[0] as {
			children: { fields?: { doc?: unknown } }[];
		};

		expect(unresolved).toEqual([]);
		expect(paragraph.children[1]?.fields?.doc).toEqual({
			relationTo: "pages",
			value: "p1",
		});
	});

	it("reports the same ref once per place it appears", () => {
		const { unresolved } = applyRefs(
			{ a: ref("missing", "x"), b: ref("missing", "x") },
			NONE,
		);

		expect(unresolved).toHaveLength(2);
	});

	it("does not mutate the data it was given", () => {
		const data = { author: ref("authors", "ada") };

		applyRefs(data, KNOWN);

		expect(data.author).toEqual(ref("authors", "ada"));
	});
});
