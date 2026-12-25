import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	bootPayload,
	cleanScratch,
	findOne,
	recorder,
	writePixelFile,
} from "./helpers/payload.js";
import { defineDummySeed } from "../../src/define-seed.js";
import { call, doc, global, upload } from "../../src/entries.js";
import { localized } from "../../src/localized.js";
import { ref } from "../../src/ref.js";
import { runDummySeeds } from "../../src/run.js";
import { MEDIA_DIR } from "../fixtures/collections.js";

import type { DummySeed } from "../../src/types.js";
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
 * authors and books reference each other, which no order of seeds can satisfy. The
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
		entries: () => [
			doc("authors", {
				name: author,
				featuredBook: ref("books", book),
			}),
		],
	}),
	defineDummySeed({
		id: "books",
		entries: () => [
			doc("books", {
				title: book,
				author: ref("authors", author),
			}),
		],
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
					entries: () => [doc("tags", { name: "Release notes" })],
				}),
				defineDummySeed({
					id: "posts",
					entries: () => [
						doc("posts", {
							title: "First",
							tags: [ref("tags", "Release notes")],
						}),
					],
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
					entries: () => [
						doc("pages", {
							slug: "/home",
							title: "Home",
							layout: [
								{ blockType: "callout", tone: "info", body: "kept" },
								{
									blockType: "card",
									heading: "Later",
									link: ref("pages", "/late"),
								},
							],
						}),
					],
				}),
				defineDummySeed({
					id: "late",
					entries: () => [doc("pages", { slug: "/late", title: "Late" })],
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
						entries: () => [
							doc("authors", { name: "Aerin" }),
							doc("authors", {
								name: "Zoe",
								featuredBook: ref("authors", "Adda"),
							}),
						],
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
						entries: () => [
							doc("posts", {
								title: "Orphan",
								hero: ref("media", "nope.png"),
							}),
						],
					}),
				],
			}),
		).rejects.toThrow(/no seed wrote to "media"/);
	});
});

/* A write that carries a ref, then the document the ref names. */
const forward = (
	source: DummySeed["entries"],
	target: DummySeed["entries"],
): readonly DummySeed[] => [
	defineDummySeed({ id: "source", entries: source }),
	defineDummySeed({ id: "target", entries: target }),
];

describe("a forward ref outside a document's own data", () => {
	it("is stored in an upload's data", async () => {
		const file = writePixelFile("portrait.png");

		await runDummySeeds({
			payload,
			seeds: forward(
				() => [
					upload("portraits", file, {
						author: ref("authors", "Portrayed"),
					}),
				],
				() => [doc("authors", { name: "Portrayed" })],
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

	it("is stored when only one locale carries it", async () => {
		await runDummySeeds({
			payload,
			seeds: forward(
				() => [
					doc(
						"posts",
						localized((t) => ({
							title: "Overridden",
							tags: t({ en: [], de: [ref("tags", "Override target")] }),
						})),
					),
				],
				() => [doc("tags", { name: "Override target" })],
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
				() => {
					const page = ref("pages", "/step-target");

					return [
						doc(
							"guides",
							localized((t) => ({
								name: "Translated",
								steps: [{ label: t({ en: "Go", de: "Los" }), page }],
							})),
						),
					];
				},
				() => [doc("pages", { slug: "/step-target", title: "Target" })],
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

describe("a localized global with a forward ref", () => {
	it("is completed in every locale", async () => {
		await runDummySeeds({
			payload,
			seeds: forward(
				() => [
					global(
						"site-settings",
						localized((t) => ({
							title: t({ en: "Settings", de: "Einstellungen" }),
							homepage: ref("pages", "/later-home"),
						})),
					),
				],
				() => [doc("pages", { slug: "/later-home", title: "Later" })],
			),
		});

		const page = await findOne(payload, "pages", {
			slug: { equals: "/later-home" },
		});

		expect(
			await payload.findGlobal({
				slug: "site-settings",
				locale: "all",
				depth: 0,
				overrideAccess: true,
			}),
		).toMatchObject({
			title: { en: "Settings", de: "Einstellungen" },
			homepage: page.id,
		});
	});
});

describe("a ref to a document a call replaced", () => {
	it("resolves to the new one", async () => {
		await runDummySeeds({
			payload,
			seeds: forward(
				() => [
					doc("tags", { name: "Replaced" }),
					call("replace the tag", async ({ payload: raw, id }) => {
						await raw.delete({
							collection: "tags",
							id: await id("tags", "Replaced"),
							overrideAccess: true,
						});

						for (const name of ["Takes the id", "Replaced"]) {
							// eslint-disable-next-line no-await-in-loop -- the order decides the ids
							await raw.create({
								collection: "tags",
								data: { name },
								overrideAccess: true,
							});
						}
					}),
				],
				() => [
					doc("posts", {
						title: "Tagged late",
						tags: [ref("tags", "Replaced")],
					}),
				],
			),
		});

		const tag = await findOne(payload, "tags", {
			name: { equals: "Replaced" },
		});

		expect(
			await findOne(payload, "posts", { title: { equals: "Tagged late" } }),
		).toMatchObject({ tags: [tag.id] });
	});
});

describe("a mistyped ref outside a document's own data", () => {
	/* The row it leaves out must not surface as a row count that does not match. */
	it("fails the run from one locale, naming the keys that exist", async () => {
		await expect(
			runDummySeeds({
				payload,
				seeds: forward(
					() => [
						doc(
							"guides",
							localized((t) => ({
								name: "Mistyped",
								steps: t({
									en: [{ label: "Go" }],
									de: [{ label: "Los", page: ref("pages", "/mistypd") }],
								}),
							})),
						),
					],
					() => [doc("pages", { slug: "/mistyped", title: "Target" })],
				),
			}),
		).rejects.toThrow(
			/guides "Mistyped" \(seed "source"\) -> pages:"\/mistypd"[\s\S]*has: \/mistyped/,
		);
	});
});
