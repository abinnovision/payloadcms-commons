import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { defineDummySeed } from "../../src/define-seed.js";
import { runDummySeeds } from "../../src/run.js";
import { MEDIA_DIR } from "../fixtures/collections.js";
import {
	bootPayload,
	cleanScratch,
	findOne,
	recorder,
	writePixelFile,
} from "./helpers/payload.js";

import type { DummyContext, DummySeed } from "../../src/types.js";
import type { CollectionConfig, Payload } from "payload";

/** An upload whose own data carries a relationship. */
const portraits: CollectionConfig = {
	slug: "portraits",
	upload: { staticDir: MEDIA_DIR, mimeTypes: ["image/*"] },
	fields: [{ name: "author", type: "relationship", relationTo: "authors" }],
};

/** Rows shared across locales that carry a ref next to a localized label. */
const guides: CollectionConfig = {
	slug: "guides",
	fields: [
		{ name: "name", type: "text", required: true, unique: true, index: true },
		{
			name: "steps",
			type: "array",
			fields: [
				{ name: "label", type: "text", localized: true },
				{ name: "page", type: "relationship", relationTo: "pages" },
			],
		},
	],
};

let payload: Payload;

beforeAll(async () => {
	({ payload } = await bootPayload({
		key: "replay",
		collections: [portraits, guides],
	}));
});

afterAll(async () => {
	cleanScratch();
	rmSync(MEDIA_DIR, { recursive: true, force: true });
	await payload.destroy();
});

/*
 * authors and books reference each other, which dependsOn cannot express. The
 * pair is parameterised so each test owns its documents: sharing them would let
 * an earlier test's rows resolve the refs from the database, which is correct
 * behaviour but not what these tests are checking.
 */
const mutualPair = (
	author: string,
	book: string,
): readonly [
	ReturnType<typeof defineDummySeed>,
	ReturnType<typeof defineDummySeed>,
] => [
	defineDummySeed({
		id: "authors",
		run: async (ctx) => {
			await ctx.doc("authors", {
				name: author,
				featuredBook: ctx.ref("books", book),
			});
		},
	}),
	defineDummySeed({
		id: "books",
		dependsOn: ["authors"],
		run: async (ctx) => {
			await ctx.doc("books", {
				title: book,
				author: ctx.ref("authors", author),
			});
		},
	}),
];

describe("the replay pass", () => {
	it("links two mutually referencing collections, both ways", async () => {
		const result = await runDummySeeds({
			payload,
			seeds: [...mutualPair("Ada", "Notes")],
		});
		const authors = await payload.find({
			collection: "authors",
			where: { name: { equals: "Ada" } },
			depth: 0,
			overrideAccess: true,
		});
		const books = await payload.find({
			collection: "books",
			where: { title: { equals: "Notes" } },
			depth: 0,
			overrideAccess: true,
		});

		expect(result.replayed).toBe(1);
		expect(authors.docs[0]?.["featuredBook"]).toBe(books.docs[0]?.id);
		expect(books.docs[0]?.["author"]).toBe(authors.docs[0]?.id);
	});

	it("reports the first write as deferred", async () => {
		const { reporter, events } = recorder();

		await runDummySeeds({
			payload,
			seeds: [...mutualPair("Grace", "Logs")],
			reporter,
		});

		expect(events).toContainEqual(
			expect.objectContaining({ slug: "authors", action: "deferred" }),
		);
	});

	it("needs no replay when every ref points backwards", async () => {
		const result = await runDummySeeds({
			payload,
			seeds: [
				defineDummySeed({
					id: "tags",
					run: async (ctx) => {
						await ctx.doc("tags", { name: "Release notes" });
					},
				}),
				defineDummySeed({
					id: "posts",
					dependsOn: ["tags"],
					run: async (ctx) => {
						await ctx.doc("posts", {
							title: "First",
							tags: [ctx.ref("tags", "Release notes")],
						});
					},
				}),
			],
		});

		expect(result.replayed).toBe(0);
	});

	it("resolves a forward ref nested inside a blocks field", async () => {
		await runDummySeeds({
			payload,
			seeds: [
				defineDummySeed({
					id: "home",
					run: async (ctx) => {
						await ctx.doc("pages", {
							slug: "/home",
							title: "Home",
							layout: [
								{ blockType: "callout", tone: "info", body: "kept" },
								{
									blockType: "card",
									heading: "Later",
									link: ctx.ref("pages", "/late"),
								},
							],
						});
					},
				}),
				defineDummySeed({
					id: "late",
					dependsOn: ["home"],
					run: async (ctx) => {
						await ctx.doc("pages", { slug: "/late", title: "Late" });
					},
				}),
			],
		});

		const home = await payload.find({
			collection: "pages",
			where: { slug: { equals: "/home" } },
			depth: 0,
			overrideAccess: true,
		});
		const late = await payload.find({
			collection: "pages",
			where: { slug: { equals: "/late" } },
			depth: 0,
			overrideAccess: true,
		});
		const layout = home.docs[0]?.["layout"] as {
			blockType: string;
			link?: string;
		}[];

		expect(layout).toHaveLength(2);
		expect(layout[1]?.link).toBe(late.docs[0]?.id);
	});

	it("names a ref that can never resolve, and the keys that do exist", async () => {
		await expect(
			runDummySeeds({
				payload,
				seeds: [
					defineDummySeed({
						id: "authors",
						run: async (ctx) => {
							await ctx.doc("authors", { name: "Aerin" });
							await ctx.doc("authors", {
								name: "Zoe",
								featuredBook: ctx.ref("authors", "Adda"),
							});
						},
					}),
				],
			}),
		).rejects.toThrow(
			/refs never resolved[\s\S]*authors:"Adda"[\s\S]*has: Zoe|Aerin/,
		);
	});

	it("says no seed wrote to the collection when none did", async () => {
		await expect(
			runDummySeeds({
				payload,
				seeds: [
					defineDummySeed({
						id: "posts",
						run: async (ctx) => {
							await ctx.doc("posts", {
								title: "Orphan",
								hero: ctx.ref("media", "nope.png"),
							});
						},
					}),
				],
			}),
		).rejects.toThrow(/no seed wrote to "media"/);
	});
});

/* A write that carries a ref, then the document the ref names. */
const forward = (
	run: (ctx: DummyContext) => Promise<void>,
	target: (ctx: DummyContext) => Promise<void>,
): readonly DummySeed[] => [
	defineDummySeed({ id: "source", run }),
	defineDummySeed({ id: "target", dependsOn: ["source"], run: target }),
];

describe("a forward ref outside a document's own data", () => {
	it("is stored in an upload's data", async () => {
		const file = writePixelFile("portrait.png");

		await runDummySeeds({
			payload,
			seeds: forward(
				async (ctx) => {
					await ctx.upload("portraits", file, {
						author: ctx.ref("authors", "Portrayed"),
					});
				},
				async (ctx) => {
					await ctx.doc("authors", { name: "Portrayed" });
				},
			),
		});

		const author = await findOne(payload, "authors", {
			name: { equals: "Portrayed" },
		});
		const portrait = await findOne(payload, "portraits", {
			filename: { contains: "portrait" },
		});

		expect(portrait["author"]).toBe(author.id);
	});

	it("is stored when only a locale override carries it", async () => {
		await runDummySeeds({
			payload,
			seeds: forward(
				async (ctx) => {
					await ctx.doc(
						"posts",
						{ title: "Overridden" },
						{
							locales: { de: { tags: [ctx.ref("tags", "Override target")] } },
						},
					);
				},
				async (ctx) => {
					await ctx.doc("tags", { name: "Override target" });
				},
			),
		});

		const tag = await findOne(payload, "tags", {
			name: { equals: "Override target" },
		});
		const post = await findOne(
			payload,
			"posts",
			{ title: { equals: "Overridden" } },
			"de",
		);

		expect(post["tags"]).toEqual([tag.id]);
	});

	it("is stored in a shared row together with the row's translation", async () => {
		await runDummySeeds({
			payload,
			seeds: forward(
				async (ctx) => {
					const page = ctx.ref("pages", "/step-target");

					await ctx.doc(
						"guides",
						{ name: "Translated", steps: [{ label: "Go", page }] },
						{ locales: { de: { steps: [{ label: "Los", page }] } } },
					);
				},
				async (ctx) => {
					await ctx.doc("pages", { slug: "/step-target", title: "Target" });
				},
			),
		});

		const page = await findOne(payload, "pages", {
			slug: { equals: "/step-target" },
		});
		const where = { name: { equals: "Translated" } };

		expect(await findOne(payload, "guides", where, "en")).toMatchObject({
			steps: [{ label: "Go", page: page.id }],
		});
		expect(await findOne(payload, "guides", where, "de")).toMatchObject({
			steps: [{ label: "Los", page: page.id }],
		});
	});
});

describe("a mistyped ref outside a document's own data", () => {
	/* The row it leaves out must not surface as a row count that does not match. */
	it("fails the run from a locale override, naming the keys that exist", async () => {
		await expect(
			runDummySeeds({
				payload,
				seeds: forward(
					async (ctx) => {
						await ctx.doc(
							"guides",
							{ name: "Mistyped", steps: [{ label: "Go" }] },
							{
								locales: {
									de: {
										steps: [
											{ label: "Los", page: ctx.ref("pages", "/mistypd") },
										],
									},
								},
							},
						);
					},
					async (ctx) => {
						await ctx.doc("pages", { slug: "/mistyped", title: "Target" });
					},
				),
			}),
		).rejects.toThrow(
			/guides "Mistyped" \(seed "source"\) -> pages:"\/mistypd"[\s\S]*has: \/mistyped/,
		);
	});
});
