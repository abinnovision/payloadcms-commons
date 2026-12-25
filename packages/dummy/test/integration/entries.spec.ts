import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { defineDummySeed } from "../../src/define-seed.js";
import { doc, global, upload } from "../../src/entries.js";
import { localized } from "../../src/localized.js";
import { polyRef, ref } from "../../src/ref.js";
import { runDummySeeds } from "../../src/run.js";
import { content } from "../builders/seeds.js";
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

	it("writes documents, uploads and globals in every locale", async () => {
		const file = writePixelFile("declared.png");
		const layout = [{ blockType: "card" as const, heading: "Card" }];

		const state = await stateAfter([
			defineDummySeed({
				id: "content",
				entries: () => [
					doc("posts", {
						title: "First",
						tags: [ref("tags", "News")],
						related: [polyRef("pages", "/")],
						hero: ref("media", "declared.png"),
					}),
					doc(
						"pages",
						localized((t) => ({
							slug: "/",
							title: t({ en: "Home", de: "Startseite" }),
							layout,
						})),
					),
					doc(
						"pages",
						localized((t) => ({
							slug: "/about",
							title: t({ en: "About", de: "Über uns" }),
						})),
						{ keepIfExists: true },
					),
					upload(
						"media",
						file,
						localized((t) => ({
							alt: t({ en: "Declared", de: "Deklariert" }),
						})),
					),
				],
			}),
			defineDummySeed({
				id: "rest",
				entries: async () => {
					const name = await Promise.resolve("News");

					return [
						doc("tags", { name }),
						global("site-settings", {
							title: "Settings",
							homepage: ref("pages", "/"),
						}),
					];
				},
			}),
		]);

		expect(state).toMatchObject({
			pages: [
				{ slug: "/", title: { en: "Home", de: "Startseite" } },
				{ slug: "/about", title: { en: "About", de: "Über uns" } },
			],
			posts: [
				{
					title: "First",
					tags: [1],
					related: [{ relationTo: "pages", value: 1 }],
					hero: 1,
				},
			],
			tags: [{ name: "News" }],
			media: [{ alt: { en: "Declared", de: "Deklariert" } }],
			"global:site-settings": { title: { en: "Settings" }, homepage: 1 },
		});
	});

	it("is completed by the replay when a later seed writes the target", async () => {
		await runDummySeeds({
			payload,
			seeds: [
				...content(() => [
					doc("books", {
						title: "Declared first",
						author: ref("authors", "Written later"),
					}),
				]),
				defineDummySeed({
					id: "authors",
					entries: () => [doc("authors", { name: "Written later" })],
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
			seeds: content(
				() => [
					doc("tags", { name: "Not written" }),
					doc("ambiguous", { code: "a", label: "b" }),
				],
				"last",
			),
		},
		{
			where: "a ref inside localized data",
			seeds: content(
				() => [
					doc("tags", { name: "Not written" }),
					doc(
						"posts",
						localized(() => ({
							title: "Not written",
							related: [polyRef("ambiguous", "a")],
						})),
					),
				],
				"last",
			),
		},
	])("is refused in $where before anything is written", async ({ seeds }) => {
		await runDummySeeds({
			payload,
			seeds: content(() => [doc("snippets", { key: "kept", body: "1" })]),
		});

		await expect(
			runDummySeeds({
				payload,
				seeds: [
					defineDummySeed({
						id: "first",
						entries: () => [doc("tags", { name: "Not written" })],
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
