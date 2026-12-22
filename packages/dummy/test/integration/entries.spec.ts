import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { defineDummySeed } from "../../src/define-seed.js";
import { runDummySeeds } from "../../src/run.js";
import { entries } from "../builders/seeds.js";
import { MEDIA_DIR } from "../fixtures/collections.js";
import {
	bootPayload,
	cleanScratch,
	findAll,
	findOne,
	storedState,
	writePixelFile,
} from "./helpers/payload.js";

import type { Payload } from "payload";

let payload: Payload;

beforeAll(async () => {
	({ payload } = await bootPayload({ key: "entries" }));
});

afterAll(async () => {
	cleanScratch();
	rmSync(MEDIA_DIR, { recursive: true, force: true });
	await payload.destroy();
});

describe("a seed declared as entries", () => {
	const collections = ["pages", "posts", "tags", "media"];

	/* Rows get a random id with every write, documents count up from an empty table. */
	const stateAfter = async (
		seeds: Parameters<typeof runDummySeeds>[0]["seeds"],
	): Promise<unknown> => {
		await runDummySeeds({
			payload,
			seeds,
			fresh: true,
			resetCollections: collections,
		});

		const state = await storedState(payload, {
			collections,
			globals: ["site-settings"],
		});

		return JSON.parse(
			JSON.stringify(state, (key, value: unknown) =>
				key === "id" && typeof value === "string" ? "row" : value,
			),
		) as unknown;
	};

	it("leaves what the same seed leaves as run", async () => {
		const file = writePixelFile("declared.png");
		const layout = [{ blockType: "card" as const, heading: "Card" }];
		const translated = { locales: { de: { title: "Startseite" } } };

		const declared = await stateAfter([
			defineDummySeed({
				id: "content",
				entries: (d) => [
					d.doc("posts", {
						title: "First",
						tags: [d.ref("tags", "News")],
						related: [d.polyRef("pages", "/")],
						hero: d.ref("media", "declared.png"),
					}),
					d.doc("pages", { slug: "/", title: "Home", layout }, translated),
					d.doc(
						"pages",
						d.localized((t) => ({
							slug: "/about",
							title: t({ en: "About", de: "Über uns" }),
						})),
						{ keepIfExists: true },
					),
					d.upload("media", file, { alt: "Declared" }),
				],
			}),
			defineDummySeed({
				id: "rest",
				dependsOn: ["content"],
				entries: async (d) => {
					const name = await Promise.resolve("News");

					return [
						d.doc("tags", { name }),
						d.global("site-settings", {
							title: "Settings",
							homepage: d.ref("pages", "/"),
						}),
					];
				},
			}),
		]);

		const written = await stateAfter([
			defineDummySeed({
				id: "content",
				run: async (ctx) => {
					await ctx.doc("posts", {
						title: "First",
						tags: [ctx.ref("tags", "News")],
						related: [ctx.polyRef("pages", "/")],
						hero: ctx.ref("media", "declared.png"),
					});
					await ctx.doc(
						"pages",
						{ slug: "/", title: "Home", layout },
						translated,
					);
					await ctx.doc(
						"pages",
						ctx.localized((t) => ({
							slug: "/about",
							title: t({ en: "About", de: "Über uns" }),
						})),
						{ keepIfExists: true },
					);
					await ctx.upload("media", file, { alt: "Declared" });
				},
			}),
			defineDummySeed({
				id: "rest",
				dependsOn: ["content"],
				run: async (ctx) => {
					await ctx.doc("tags", { name: "News" });
					await ctx.global("site-settings", {
						title: "Settings",
						homepage: ctx.ref("pages", "/"),
					});
				},
			}),
		]);

		expect(declared).toEqual(written);
		expect(declared).toMatchObject({
			pages: [
				{ slug: "/", title: { en: "Home", de: "Startseite" } },
				{ slug: "/about", title: { en: "About", de: "Über uns" } },
			],
			posts: [{ title: "First", tags: [1], hero: 1 }],
			tags: [{ name: "News" }],
			media: [{ alt: { en: "Declared" } }],
		});
	});

	it("is completed by the replay when a seed with run writes the target", async () => {
		await runDummySeeds({
			payload,
			seeds: [
				...entries((d) => [
					d.doc("books", {
						title: "Declared first",
						author: d.ref("authors", "Written later"),
					}),
				]),
				defineDummySeed({
					id: "authors",
					run: async (ctx) => {
						await ctx.doc("authors", { name: "Written later" });
					},
				}),
			],
		});

		const author = await findOne(payload, "authors", {
			name: { equals: "Written later" },
		});

		expect(
			await findOne(payload, "books", { title: { equals: "Declared first" } }),
		).toMatchObject({ author: author.id });
	});
});

describe("a natural key that cannot be derived", () => {
	it.each([
		{
			where: "the last entry of the last seed",
			seeds: entries(
				(d) => [
					d.doc("tags", { name: "Not written" }),
					d.doc("ambiguous", { code: "a", label: "b" }),
				],
				"last",
			),
		},
		{
			where: "a ref inside localized data",
			seeds: entries(
				(d) => [
					d.doc("tags", { name: "Not written" }),
					d.doc(
						"posts",
						d.localized(() => ({
							title: "Not written",
							related: [d.polyRef("ambiguous", "a")],
						})),
					),
				],
				"last",
			),
		},
	])("is refused in $where before anything is written", async ({ seeds }) => {
		await runDummySeeds({
			payload,
			seeds: entries((d) => [d.doc("snippets", { key: "kept", body: "1" })]),
		});

		await expect(
			runDummySeeds({
				payload,
				seeds: [
					defineDummySeed({
						id: "first",
						run: async (ctx) => {
							await ctx.doc("tags", { name: "Not written" });
						},
					}),
					...seeds,
				],
				fresh: true,
				resetCollections: ["snippets"],
			}),
		).rejects.toThrow(/"ambiguous" has more than one unique field/);

		expect(
			await findAll(payload, "tags", { name: { equals: "Not written" } }),
		).toEqual([]);
		expect(
			await findAll(payload, "snippets", { key: { equals: "kept" } }),
		).toHaveLength(1);
	});
});
