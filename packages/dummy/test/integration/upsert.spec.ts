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
import { runDummySeeds } from "../../src/run.js";
import { content } from "../builders/seeds.js";

import type { DummyRunOptions, DummySeed } from "../../src/types.js";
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

let payload: Payload;

beforeAll(async () => {
	({ payload } = await bootPayload({ key: "upsert", collections: [rounds] }));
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
		run: async (ctx) => {
			await ctx.doc("pages", { slug: `/${prefix}`, title });
			await ctx.doc("pages", { slug: `/${prefix}/about`, title: "About" });
		},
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
						run: async (ctx) => {
							await ctx.doc("pages", { title: "No slug" });
						},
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
						run: async (ctx) => {
							await ctx.doc("pages", {
								slug: ctx.ref("pages", "/"),
								title: "x",
							});
						},
					}),
				],
			}),
		).rejects.toThrow(/natural key "slug" carries a ref/);
	});

	it("leaves an existing document alone with keepIfExists", async () => {
		const seed = (title: string) =>
			defineDummySeed({
				id: "pages",
				run: async (ctx) => {
					await ctx.doc(
						"pages",
						{ slug: "/kept", title },
						{ keepIfExists: true },
					);
				},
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

	it("leaves a document alone once the keepIfSet field carries a value", async () => {
		const seed = defineDummySeed({
			id: "authors",
			run: async (ctx) => {
				await ctx.doc(
					"authors",
					{ name: "Claimed" },
					{ keepIfSet: "featuredBook" },
				);
			},
		});

		const first = await runDummySeeds({ payload, seeds: [seed] });
		const second = await runDummySeeds({ payload, seeds: [seed] });

		expect(first.writes.get("authors")).toMatchObject({ created: 1 });
		expect(second.writes.get("authors")).toMatchObject({ unchanged: 1 });

		const book = await payload.create({
			collection: "books",
			data: { title: "Claimed by an editor" },
			overrideAccess: true,
		});

		await payload.update({
			collection: "authors",
			where: { name: { equals: "Claimed" } },
			data: { featuredBook: book.id },
			overrideAccess: true,
		});

		const third = await runDummySeeds({ payload, seeds: [seed] });

		expect(third.writes.get("authors")).toMatchObject({
			updated: 0,
			skipped: 1,
		});
	});

	it("completes a document created with keepIfExists on the replay", async () => {
		const seeds = [
			defineDummySeed({
				id: "authors",
				run: async (ctx) => {
					await ctx.doc(
						"authors",
						{ name: "Placeholder", featuredBook: ctx.ref("books", "Draft") },
						{ keepIfExists: true },
					);
				},
			}),
			defineDummySeed({
				id: "books",
				dependsOn: ["authors"],
				run: async (ctx) => {
					await ctx.doc("books", { title: "Draft" });
				},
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
			content(async (ctx) => {
				await ctx.doc("pages", { slug: "/binned", title });
			});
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
				run: async (ctx) => {
					await ctx.doc("pages", { slug: "/binned-target", title: "Target" });
				},
			}),
			defineDummySeed({
				id: "posts",
				dependsOn: ["pages"],
				run: async (ctx) => {
					await ctx.doc("posts", {
						title: hero,
						related: [ctx.polyRef("pages", "/binned-target")],
					});
				},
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

describe("ctx.lookup", () => {
	it("prefers a live document to a trashed one with the same key", async () => {
		const create = (deletedAt?: string) =>
			payload.create({
				collection: "rounds",
				data: { kind: "copied", number: 1, deletedAt },
				overrideAccess: true,
			});
		const live = await create();
		const found: unknown[] = [];

		await create(new Date().toISOString());
		await runDummySeeds({
			payload,
			seeds: content(async (ctx) => {
				found.push(await ctx.lookup("rounds", { kind: "copied", number: 1 }));
			}),
			naturalKeys: { rounds: ["kind", "number"] },
		});

		expect(found).toEqual([live.id]);
	});

	it("answers the id of a document from this run and from an earlier one", async () => {
		const seen: unknown[] = [];

		await runDummySeeds({
			payload,
			seeds: content(async (ctx) => {
				await ctx.doc("tags", { name: "Looked up" });
				seen.push(await ctx.lookup("tags", "Looked up"));
			}),
		});
		await runDummySeeds({
			payload,
			seeds: content(async (ctx) => {
				seen.push(await ctx.lookup("tags", "Looked up"));
			}),
		});

		const tag = await findOne(payload, "tags", {
			name: { equals: "Looked up" },
		});

		expect(seen).toEqual([tag.id, tag.id]);
	});

	it("answers undefined for a missing document, and asks again next time", async () => {
		const seen: unknown[] = [];

		await runDummySeeds({
			payload,
			seeds: content(async (ctx) => {
				seen.push(await ctx.lookup("tags", "Not yet"));
				await ctx.payload.create({
					collection: "tags",
					data: { name: "Not yet" },
					overrideAccess: true,
				});
				seen.push(await ctx.lookup("tags", "Not yet"));
			}),
		});

		const tag = await findOne(payload, "tags", { name: { equals: "Not yet" } });

		expect(seen).toEqual([undefined, tag.id]);
	});
});

describe("ctx.id", () => {
	it("answers the id of a document, and fails where there is none", async () => {
		const seen: unknown[] = [];
		const seeds = content(async (ctx) => {
			await ctx.doc("tags", { name: "Has an id" });
			seen.push(await ctx.id("tags", "Has an id"));
			await ctx.id("tags", "Has no id");
		});

		await expect(runDummySeeds({ payload, seeds })).rejects.toThrow(
			/ctx\.id found no document tags:"Has no id"\n.*"tags" has: Has an id/,
		);

		const tag = await findOne(payload, "tags", {
			name: { equals: "Has an id" },
		});

		expect(seen).toEqual([tag.id]);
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
			content(async (ctx) => {
				for (const number of [1, 2]) {
					// eslint-disable-next-line no-await-in-loop -- one write at a time
					await ctx.doc("rounds", {
						kind: "apart",
						season: null,
						number,
						note,
					});
				}
			});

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
			content(async (ctx) => {
				await ctx.doc("tags", { name: "SS27" });
				await ctx.doc("rounds", {
					kind: "matched",
					season: ctx.ref("tags", "SS27"),
					number: null,
					note,
				});
			});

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
			content(async (ctx) => {
				const season = ctx.ref("tags", "AW27");

				await ctx.doc("tags", { name: "AW27" });
				await ctx.doc("rounds", { kind: "referred", season, number: 1 });
				await ctx.doc("rounds", {
					kind: "referred",
					season,
					number: 2,
					previous: ctx.ref("rounds", { number: 1, season, kind: "referred" }),
				});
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
		const seeds = content(async (ctx) => {
			await ctx.doc("tags", { name: "Recreated season" });
			await ctx.doc("rounds", {
				kind: "repaired",
				season: ctx.ref("tags", "Recreated season"),
				number: 1,
			});
		});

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

	it("refuses a ref part that is not written yet, naming the edge to add", async () => {
		await expect(
			run([
				defineDummySeed({
					id: "early",
					run: async (ctx) => {
						await ctx.doc("rounds", {
							kind: "early",
							season: ctx.ref("tags", "Later season"),
							number: 1,
						});
					},
				}),
				defineDummySeed({
					id: "tags",
					dependsOn: ["early"],
					run: async (ctx) => {
						await ctx.doc("tags", { name: "Later season" });
					},
				}),
			]),
		).rejects.toThrow(
			/tags:"Later season", which is not written yet.*dependsOn: \["tags"\] to seed "early"/s,
		);
		expect(
			await findAll(payload, "rounds", { kind: { equals: "early" } }),
		).toEqual([]);
	});
});
