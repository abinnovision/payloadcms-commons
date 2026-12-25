import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	bootPayload,
	edit,
	findAll,
	findOne,
	recorder,
	storedState,
} from "./helpers/payload.js";
import { defineDummySeed } from "../../src/define-seed.js";
import { call, doc } from "../../src/entries.js";
import { polyRef, ref } from "../../src/ref.js";
import { runDummySeeds } from "../../src/run.js";
import { content } from "../builders/seeds.js";

import type {
	DummyRunOptions,
	DummySeed,
	DummyEntry,
	DummyKey,
} from "../../src/types.js";
import type { CollectionConfig, Payload } from "payload";

/** Identified by three fields together, one of them a relationship. */
const rounds: CollectionConfig = {
	slug: "rounds",
	trash: true,
	fields: [
		{ name: "kind", type: "text" },
		{ name: "season", type: "relationship", relationTo: "tags" },
		{ name: "number", type: "number" },
		{ name: "note", type: "text" },
		{ name: "previous", type: "relationship", relationTo: "rounds" },
	],
};

/** A hook stores the summary in its own form, as one derived from a text is. */
const notes: CollectionConfig = {
	slug: "notes",
	fields: [{ name: "summary", type: "text" }],
	hooks: {
		beforeChange: [
			({ data }) => ({ ...data, summary: String(data["summary"]).slice(0, 8) }),
		],
	},
};

/** Creates a stage, whose key holds a reference to the season. */
const seasons: CollectionConfig = {
	slug: "seasons",
	fields: [{ name: "name", type: "text", unique: true }],
	hooks: {
		afterChange: [
			async ({ doc, operation, req }) => {
				if (operation === "create") {
					await req.payload.create({
						collection: "stages",
						data: {
							season: doc.id,
							kind: "review",
							state: "open",
							note: "By a hook",
						},
						overrideAccess: true,
						req,
					});
				}
			},
		],
	},
};

const stages: CollectionConfig = {
	slug: "stages",
	fields: [
		{ name: "season", type: "relationship", relationTo: "seasons" },
		{ name: "kind", type: "text" },
		{ name: "state", type: "text" },
		{ name: "note", type: "text" },
	],
};

let payload: Payload;

beforeAll(async () => {
	({ payload } = await bootPayload({
		key: "upsert",
		collections: [rounds, notes, seasons, stages],
	}));
});

afterAll(async () => {
	await payload.destroy();
});

/*
 * Each test owns its slugs. The specs share one database, so a test reusing
 * another's natural keys would upsert its documents and pass for the wrong
 * reason, or fail depending on the order.
 */
const pagesSeed = (prefix: string, title = "Home") =>
	defineDummySeed({
		id: "pages",
		entries: () => [
			doc("pages", { slug: `/${prefix}`, title }),
			doc("pages", { slug: `/${prefix}/about`, title: "About" }),
		],
	});

describe("runDummySeeds", () => {
	it("creates a document per natural key on a first run", async () => {
		const result = await runDummySeeds({
			payload,
			seeds: [pagesSeed("first")],
		});

		expect(result.writes.get("pages")).toMatchObject({
			created: 2,
			updated: 0,
		});
	});

	it("creates nothing on a second run", async () => {
		await runDummySeeds({ payload, seeds: [pagesSeed("second")] });

		const result = await runDummySeeds({
			payload,
			seeds: [pagesSeed("second")],
		});

		expect(result.writes.get("pages")).toMatchObject({
			created: 0,
			updated: 0,
			unchanged: 2,
		});
	});

	it("leaves the same documents, with the same ids, as the first run", async () => {
		await runDummySeeds({ payload, seeds: [pagesSeed("same")] });

		const before = await storedState(payload, { collections: ["pages"] });

		await runDummySeeds({ payload, seeds: [pagesSeed("same")] });

		expect(await storedState(payload, { collections: ["pages"] })).toEqual(
			before,
		);
	});

	it("writes a changed non-key field on a re-run", async () => {
		await runDummySeeds({ payload, seeds: [pagesSeed("changed", "Before")] });
		await runDummySeeds({ payload, seeds: [pagesSeed("changed", "After")] });

		const found = await payload.find({
			collection: "pages",
			where: { slug: { equals: "/changed" } },
			overrideAccess: true,
		});

		expect(found.docs[0]?.["title"]).toBe("After");
	});

	it("reports the seeds it ran, in order", async () => {
		const result = await runDummySeeds({
			payload,
			seeds: [pagesSeed("reported")],
		});

		expect(result.seeds).toEqual(["pages"]);
	});

	it("refuses a document with no natural key value", async () => {
		await expect(
			runDummySeeds({
				payload,
				seeds: [
					defineDummySeed({
						id: "bad",
						entries: () => [doc("pages", { title: "No slug" })],
					}),
				],
			}),
		).rejects.toThrow(/has no "slug", which is its natural key/);
	});

	it("refuses a ref in the natural key field", async () => {
		await expect(
			runDummySeeds({
				payload,
				seeds: [
					defineDummySeed({
						id: "bad",
						entries: () => [
							doc("pages", {
								slug: ref("pages", "/"),
								title: "x",
							}),
						],
					}),
				],
			}),
		).rejects.toThrow(/natural key "slug" carries a ref/);
	});

	it("leaves an existing document alone with keepIfExists", async () => {
		const seed = (title: string) =>
			defineDummySeed({
				id: "pages",
				entries: () => [
					doc("pages", { slug: "/kept", title }, { keepIfExists: true }),
				],
			});
		const { reporter, events } = recorder();

		await runDummySeeds({ payload, seeds: [seed("First")] });

		const result = await runDummySeeds({
			payload,
			seeds: [seed("Second")],
			reporter,
		});
		const found = await payload.find({
			collection: "pages",
			where: { slug: { equals: "/kept" } },
			overrideAccess: true,
		});

		expect(found.docs[0]?.["title"]).toBe("First");
		expect(result.writes.get("pages")).toMatchObject({
			created: 0,
			updated: 0,
			skipped: 1,
		});
		expect(events).toContainEqual(
			expect.objectContaining({ key: "/kept", action: "skipped" }),
		);
	});

	it("completes a document created with keepIfExists on the replay", async () => {
		const seeds = [
			defineDummySeed({
				id: "authors",
				entries: () => [
					doc(
						"authors",
						{ name: "Placeholder", featuredBook: ref("books", "Draft") },
						{ keepIfExists: true },
					),
				],
			}),
			defineDummySeed({
				id: "books",
				entries: () => [doc("books", { title: "Draft" })],
			}),
		];

		const result = await runDummySeeds({ payload, seeds });
		const authors = await payload.find({
			collection: "authors",
			where: { name: { equals: "Placeholder" } },
			depth: 0,
			overrideAccess: true,
		});
		const books = await payload.find({
			collection: "books",
			where: { title: { equals: "Draft" } },
			depth: 0,
			overrideAccess: true,
		});

		expect(result.replayed).toBe(1);
		expect(authors.docs[0]?.["featuredBook"]).toBe(books.docs[0]?.id);

		const rerun = await runDummySeeds({ payload, seeds });

		expect(rerun.replayed).toBe(0);
		expect(rerun.writes.get("authors")).toMatchObject({ skipped: 1 });
	});
});

describe("a document in the trash", () => {
	const trash = async (slug: string): Promise<void> => {
		const page = await findOne(payload, "pages", { slug: { equals: slug } });

		await edit(payload, "pages", page.id, {
			deletedAt: new Date().toISOString(),
		});
	};

	it("stays there on a re-run, without a second one next to it", async () => {
		const seeds = (title: string) =>
			content(() => [doc("pages", { slug: "/binned", title })]);
		const { reporter, events } = recorder();

		await runDummySeeds({ payload, seeds: seeds("First") });
		await trash("/binned");

		const result = await runDummySeeds({
			payload,
			seeds: seeds("Second"),
			reporter,
		});
		const found = await findAll(payload, "pages", {
			slug: { equals: "/binned" },
		});

		expect(found).toHaveLength(1);
		expect(found[0]).toMatchObject({
			title: "First",
			deletedAt: expect.any(String),
		});
		expect(result.writes.get("pages")).toMatchObject({ skipped: 1 });
		expect(events).toEqual([
			expect.objectContaining({ action: "skipped", reason: "trashed" }),
		]);
	});

	it("still resolves a ref, also when only the referring seed runs", async () => {
		const seeds = (hero: string): readonly DummySeed[] => [
			defineDummySeed({
				id: "pages",
				entries: () => [
					doc("pages", { slug: "/binned-target", title: "Target" }),
				],
			}),
			defineDummySeed({
				id: "posts",
				entries: () => [
					doc("posts", {
						title: hero,
						related: [polyRef("pages", "/binned-target")],
					}),
				],
			}),
		];

		await runDummySeeds({ payload, seeds: seeds("Before the trash") });
		await trash("/binned-target");
		await runDummySeeds({ payload, seeds: seeds("After the trash") });
		await runDummySeeds({
			payload,
			seeds: seeds("Only after the trash"),
			only: ["posts"],
		});

		const page = await findOne(payload, "pages", {
			slug: { equals: "/binned-target" },
		});

		for (const title of ["After the trash", "Only after the trash"]) {
			// eslint-disable-next-line no-await-in-loop -- two reads
			const post = await findOne(payload, "posts", {
				title: { equals: title },
			});

			expect(post["related"]).toEqual([
				{ relationTo: "pages", value: page.id },
			]);
		}
	});
});

describe("the id lookup of a call", () => {
	/* A call that reads one id into `seen`. */
	const read = (
		seen: unknown[],
		collection: string,
		key: DummyKey,
	): DummyEntry =>
		call("read", async ({ id }) => {
			seen.push(await id(collection, key));
		});

	it("prefers a live document to a trashed one with the same key", async () => {
		const create = (deletedAt?: string) =>
			payload.create({
				collection: "rounds",
				data: { kind: "copied", number: 1, deletedAt },
				overrideAccess: true,
			});
		const live = await create();
		const seen: unknown[] = [];

		await create(new Date().toISOString());
		await runDummySeeds({
			payload,
			seeds: content(() => [
				read(seen, "rounds", { kind: "copied", number: 1 }),
			]),
			naturalKeys: { rounds: ["kind", "number"] },
		});

		expect(seen).toEqual([live.id]);
	});

	it("answers for a document of this run, an earlier one and the call itself", async () => {
		const seen: unknown[] = [];

		await runDummySeeds({
			payload,
			seeds: content(() => [
				doc("tags", { name: "Looked up" }),
				read(seen, "tags", "Looked up"),
			]),
		});
		await runDummySeeds({
			payload,
			seeds: content(() => [
				read(seen, "tags", "Looked up"),
				call("create", async ({ payload: raw }) => {
					await raw.create({
						collection: "tags",
						data: { name: "Raw" },
						overrideAccess: true,
					});
				}),
				read(seen, "tags", "Raw"),
			]),
		});

		const tag = await findOne(payload, "tags", {
			name: { equals: "Looked up" },
		});
		const raw = await findOne(payload, "tags", { name: { equals: "Raw" } });

		expect(seen).toEqual([tag.id, tag.id, raw.id]);
	});

	it("fails where there is no document, naming the call", async () => {
		const seeds = content(() => [
			doc("tags", { name: "Has an id" }),
			read([], "tags", "Has no id"),
		]);

		await expect(runDummySeeds({ payload, seeds })).rejects.toThrow(
			/call "read": id found no document tags:"Has no id"\n.*"tags" has: Has an id/,
		);
	});
});

describe("a natural key of several fields", () => {
	const run = (
		seeds: DummyRunOptions["seeds"],
	): ReturnType<typeof runDummySeeds> =>
		runDummySeeds({
			payload,
			seeds,
			naturalKeys: { rounds: ["kind", "season", "number"] },
		});

	it("keeps two documents apart that differ in one part, over two runs", async () => {
		const seeds = (note: string) =>
			content(() =>
				[1, 2].map((number) =>
					doc("rounds", { kind: "apart", season: null, number, note }),
				),
			);

		await run(seeds("First"));

		const before = await findAll(payload, "rounds", {
			kind: { equals: "apart" },
		});

		await run(seeds("Second"));

		const after = await findAll(payload, "rounds", {
			kind: { equals: "apart" },
		});

		expect(before).toHaveLength(2);
		expect(after.map(({ id }) => id)).toEqual(before.map(({ id }) => id));
		expect(after.map((it) => it["note"])).toEqual(["Second", "Second"]);
	});

	/* `unowned` is what a key that does not match by itself would end in. */
	it("matches a ref part and a null part in the database", async () => {
		const seeds = (note: string) =>
			content(() => [
				doc("tags", { name: "SS27" }),
				doc("rounds", {
					kind: "matched",
					season: ref("tags", "SS27"),
					number: null,
					note,
				}),
			]);

		await run(seeds("First"));
		await payload.db.deleteMany({
			collection: "payload-kv",
			where: { key: { contains: ":rounds:" } },
		});

		const result = await run(seeds("Second"));

		expect(result.writes.get("rounds")).toMatchObject({
			created: 0,
			skipped: 1,
		});
	});

	it("resolves a ref to such a document in a relationship field", async () => {
		await run(
			content(() => {
				const season = ref("tags", "AW27");

				return [
					doc("tags", { name: "AW27" }),
					doc("rounds", { kind: "referred", season, number: 1 }),
					doc("rounds", {
						kind: "referred",
						season,
						number: 2,
						previous: ref("rounds", { number: 1, season, kind: "referred" }),
					}),
				];
			}),
		);

		const [first, second] = await findAll(payload, "rounds", {
			kind: { equals: "referred" },
		}).then((found) =>
			found.sort((a, b) => Number(a["number"]) - Number(b["number"])),
		);

		expect(second?.["previous"]).toBe(first?.id);
	});

	it("repairs a document after the target of a ref part was recreated", async () => {
		const seeds = content(() => [
			doc("tags", { name: "Recreated season" }),
			doc("rounds", {
				kind: "repaired",
				season: ref("tags", "Recreated season"),
				number: 1,
			}),
		]);

		await run(seeds);

		const before = await findOne(payload, "tags", {
			name: { equals: "Recreated season" },
		});

		await payload.delete({
			collection: "tags",
			id: before.id,
			overrideAccess: true,
		});
		await run(seeds);

		const season = await findOne(payload, "tags", {
			name: { equals: "Recreated season" },
		});
		const found = await findAll(payload, "rounds", {
			kind: { equals: "repaired" },
		});

		expect(found).toHaveLength(1);
		expect(found[0]?.["season"]).toBe(season.id);
	});

	it("refuses a ref part that is not written yet, naming what to move", async () => {
		await expect(
			run([
				defineDummySeed({
					id: "early",
					entries: () => [
						doc("rounds", {
							kind: "early",
							season: ref("tags", "Later season"),
							number: 1,
						}),
					],
				}),
				defineDummySeed({
					id: "tags",
					entries: () => [doc("tags", { name: "Later season" })],
				}),
			]),
		).rejects.toThrow(
			/tags:"Later season", which is not written yet.*Move the entry that writes it/s,
		);
		expect(
			await findAll(payload, "rounds", { kind: { equals: "early" } }),
		).toEqual([]);
	});
});

describe("a natural key that a hook overwrites", () => {
	it("finds each document again by the seed's record", async () => {
		const seeds = content(() => [
			doc("notes", { summary: "Longer than eight" }),
			doc("notes", { summary: "Longer than eight, too" }),
		]);
		const options = { payload, seeds, naturalKeys: { notes: "summary" } };

		await runDummySeeds(options);

		const first = await findAll(payload, "notes");

		expect(first).toHaveLength(2);

		await runDummySeeds(options);
		await runDummySeeds({ ...options, force: true });

		expect((await findAll(payload, "notes")).map((it) => it.id)).toEqual(
			first.map((it) => it.id),
		);
	});
});

describe("a document a hook created, named by a key of several fields", () => {
	it("gets the entry's fields and keeps the others", async () => {
		const seeds = content(() => [
			doc("seasons", { name: "Hooked" }),
			doc("stages", {
				season: ref("seasons", "Hooked"),
				kind: "review",
				state: "skipped",
			}),
		]);
		const options = {
			payload,
			seeds,
			naturalKeys: { stages: ["season", "kind"] },
		};

		await runDummySeeds(options);

		const found = await findAll(payload, "stages");

		expect(found).toHaveLength(1);
		expect(found[0]).toMatchObject({ state: "skipped", note: "By a hook" });

		const again = await runDummySeeds(options);

		expect(again.writes.get("stages")).toMatchObject({ unchanged: 1 });
	});
});
