import { rmSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { defineDummySeed } from "../../src/define-seed.js";
import { runDummySeeds } from "../../src/run.js";
import { content } from "../builders/seeds.js";
import { MEDIA_DIR } from "../fixtures/collections.js";
import {
	bootPayload,
	cleanScratch,
	edit,
	findAll,
	findOne,
	recorder,
	writePixelFile,
} from "./helpers/payload.js";

import type { DummyRunOptions, DummySeed } from "../../src/types.js";
import type { CollectionConfig, Payload } from "payload";

/** Cannot exist without its shelf, so the shelf cannot be deleted first. */
const boxes: CollectionConfig = {
	slug: "boxes",
	fields: [
		{ name: "name", type: "text", required: true, unique: true, index: true },
		{
			name: "shelf",
			type: "relationship",
			relationTo: "shelves",
			required: true,
		},
	],
};

/** Identified by two fields, which the database lets two documents share. */
const rounds: CollectionConfig = {
	slug: "rounds",
	fields: [
		{ name: "kind", type: "text" },
		{ name: "number", type: "number" },
		{ name: "previous", type: "relationship", relationTo: "rounds" },
	],
};

let payload: Payload;

beforeAll(async () => {
	({ payload } = await bootPayload({
		key: "prune",
		collections: [boxes, rounds],
	}));
});

/*
 * A run looks at every record there is, so what another test left behind would
 * be reported here too.
 */
beforeEach(async () => {
	await payload.kv.clear();
});

afterAll(async () => {
	cleanScratch();
	rmSync(MEDIA_DIR, { recursive: true, force: true });
	await payload.destroy();
});

const run = async (
	seeds: readonly DummySeed[],
	options: Partial<DummyRunOptions> = {},
): Promise<
	Pick<ReturnType<typeof recorder>, "events" | "undeclared"> & {
		writes: (slug: string) => unknown;
	}
> => {
	const { reporter, events, undeclared } = recorder();
	const result = await runDummySeeds({ payload, seeds, reporter, ...options });

	return { events, undeclared, writes: (slug) => result.writes.get(slug) };
};

const tags = (...names: string[]): readonly DummySeed[] =>
	content(async (ctx) => {
		for (const name of names) {
			// eslint-disable-next-line no-await-in-loop -- one write at a time
			await ctx.doc("tags", { name });
		}
	});

const tagNames = async (prefix: string): Promise<unknown[]> =>
	(await findAll(payload, "tags", { name: { contains: prefix } }))
		.map((it) => it["name"])
		.sort();

const nothing = content(() => Promise.resolve());

describe("an undeclared document", () => {
	it("is reported on every run and deleted by none without prune", async () => {
		await run(tags("plain kept", "plain dropped"));

		for (const attempt of [1, 2]) {
			// eslint-disable-next-line no-await-in-loop -- one run after the other
			const { undeclared } = await run(tags("plain kept"));

			expect(undeclared, `run ${String(attempt)}`).toEqual([
				{ slug: "tags", key: "plain dropped" },
			]);
		}

		expect(await tagNames("plain")).toEqual(["plain dropped", "plain kept"]);
	});

	it("is deleted with prune, and nothing else is", async () => {
		await payload.create({
			collection: "tags",
			data: { name: "pruned by hand" },
			overrideAccess: true,
		});
		await run(tags("pruned kept", "pruned dropped"));

		const { events, undeclared, writes } = await run(tags("pruned kept"), {
			prune: true,
		});

		expect(await tagNames("pruned")).toEqual(["pruned by hand", "pruned kept"]);
		expect(undeclared).toEqual([]);
		expect(writes("tags")).toMatchObject({ unchanged: 1, deleted: 1 });
		expect(events).toContainEqual({
			kind: "collection",
			slug: "tags",
			key: "pruned dropped",
			action: "deleted",
		});

		const rerun = await run(tags("pruned kept"));

		expect(rerun.undeclared).toEqual([]);
	});

	it("stays unreported once a person deleted it", async () => {
		await run(tags("deleted by hand"));
		await payload.delete({
			collection: "tags",
			where: { name: { equals: "deleted by hand" } },
			overrideAccess: true,
		});

		expect((await run(nothing)).undeclared).toEqual([]);
		expect((await run(nothing, { prune: true })).undeclared).toEqual([]);
	});

	it("is deleted after an older document that requires it", async () => {
		const seeds = (...shelfNames: string[]) =>
			content(async (ctx) => {
				for (const name of shelfNames) {
					// eslint-disable-next-line no-await-in-loop -- one write at a time
					await ctx.doc("shelves", { name });
					// eslint-disable-next-line no-await-in-loop -- as above
					await ctx.doc("boxes", {
						name: "Moved along",
						shelf: ctx.ref("shelves", name),
					});
				}
			});

		await run(seeds("Old shelf"));
		await run(seeds("Old shelf", "New shelf"));

		const { events } = await run(nothing, { prune: true });

		expect(events).toEqual(
			["Moved along", "Old shelf", "New shelf"].map((key) =>
				expect.objectContaining({ key, action: "deleted" }),
			),
		);
		expect(
			await findAll(payload, "shelves", { name: { contains: "shelf" } }),
		).toEqual([]);
	});

	it("stops the run when it cannot be deleted, with all others gone", async () => {
		await run(
			content(async (ctx) => {
				await ctx.doc("shelves", { name: "Movable" });
				await ctx.doc("shelves", { name: "Fixed" });
				await ctx.doc("shelves", { name: "Movable too" });
			}),
		);

		await expect(run(nothing, { prune: true })).rejects.toThrow(
			/shelves "Fixed": the shelf is fixed to the wall/,
		);
		expect((await findAll(payload, "shelves")).map((it) => it["name"])).toEqual(
			["Fixed"],
		);
		expect((await run(nothing)).undeclared).toEqual([
			{ slug: "shelves", key: "Fixed" },
		]);
	});
});

describe("a document prune leaves alone", () => {
	const page = (slug: string): readonly DummySeed[] =>
		content(async (ctx) => {
			await ctx.doc("pages", { slug, title: "Seeded" });
		});
	const pageId = async (slug: string): Promise<number | string> =>
		(await findOne(payload, "pages", { slug: { equals: slug } })).id;

	it.each([
		{ why: "a person edited", slug: "/edited", data: { title: "Edited" } },
		{
			why: "a person has a pending draft of",
			slug: "/drafted",
			data: { title: "Drafted" },
			draft: true,
		},
		{
			why: "a person moved to the trash",
			slug: "/binned",
			data: { deletedAt: new Date().toISOString() },
		},
	])("is one $why, and it is not reported", async ({ slug, data, draft }) => {
		await run(page(slug));

		const id = await pageId(slug);

		await edit(payload, "pages", id, data, { draft: draft ?? false });

		expect((await run(nothing)).undeclared).toEqual([]);
		expect((await run(nothing, { prune: true })).undeclared).toEqual([]);
		expect(await pageId(slug)).toBe(id);
	});

	it("is one the run itself moved to the trash", async () => {
		await run(page("/binned-by-the-run"));

		const id = await pageId("/binned-by-the-run");
		const { undeclared } = await run(
			content(async (ctx) => {
				await ctx.payload.update({
					collection: "pages",
					id,
					data: { deletedAt: new Date().toISOString() },
					overrideAccess: true,
				});
			}),
			{ prune: true },
		);

		expect(undeclared).toEqual([]);
		expect((await run(nothing, { prune: true })).undeclared).toEqual([]);
		expect(await pageId("/binned-by-the-run")).toBe(id);
	});

	it("is one without timestamps, and it is not reported", async () => {
		await run(
			content(async (ctx) => {
				await ctx.doc("untimed", { name: "Untimed" });
			}),
		);

		expect((await run(nothing)).undeclared).toEqual([]);
		expect((await run(nothing, { prune: true })).undeclared).toEqual([]);
		expect(await findAll(payload, "untimed")).toHaveLength(1);
	});

	it("is one that only a ref or a lookup points at", async () => {
		await run(tags("referred to", "looked up"));

		const { undeclared } = await run(
			content(async (ctx) => {
				await ctx.lookup("tags", "looked up");
				await ctx.doc("posts", {
					title: "Refers to a tag",
					tags: [ctx.ref("tags", "referred to")],
				});
			}),
			{ prune: true },
		);

		expect(undeclared).toEqual([]);
		expect(await tagNames("referred to")).toHaveLength(1);
		expect(await tagNames("looked up")).toHaveLength(1);
	});

	it("is one declared by another key after naturalKeys changed", async () => {
		const seeds = content(async (ctx) => {
			await ctx.doc("ambiguous", { code: "code", label: "label" });
		});

		await run(seeds, { naturalKeys: { ambiguous: "code" } });

		const { undeclared, writes } = await run(seeds, {
			naturalKeys: { ambiguous: "label" },
			prune: true,
		});

		expect(undeclared).toEqual([]);
		expect(writes("ambiguous")).toMatchObject({ unchanged: 1, deleted: 0 });
		expect(await findAll(payload, "ambiguous")).toHaveLength(1);
	});

	it("is one a person copied, and refs still point at it", async () => {
		const seeds = content(async (ctx) => {
			await ctx.doc("rounds", { kind: "copied", number: 1, previous: null });
			await ctx.doc("rounds", {
				kind: "copied",
				number: 2,
				previous: ctx.ref("rounds", { kind: "copied", number: 1 }),
			});
		});
		const options = {
			naturalKeys: { rounds: ["kind", "number"] },
			prune: true,
		} as const;
		const firsts = () =>
			findAll(payload, "rounds", {
				kind: { equals: "copied" },
				number: { equals: 1 },
			});

		await run(seeds, options);

		const [original] = await firsts();
		const copy = await payload.create({
			collection: "rounds",
			data: { kind: "copied", number: 1 },
			overrideAccess: true,
		});
		const { events, undeclared } = await run(seeds, options);

		expect((await firsts()).map((it) => it.id)).toEqual([
			copy.id,
			original?.id,
		]);
		expect(undeclared).toEqual([]);
		expect(events).toEqual([
			expect.objectContaining({ action: "unchanged" }),
			expect.objectContaining({ action: "unchanged" }),
		]);
		expect(
			await findOne(payload, "rounds", { number: { equals: 2 } }),
		).toMatchObject({ previous: original?.id });
	});

	it("is a global, which keeps its content", async () => {
		await run(
			content(async (ctx) => {
				await ctx.global("banner", { message: "Still here" });
			}),
			{ force: true },
		);

		expect((await run(nothing)).undeclared).toEqual([]);
		expect((await run(nothing, { prune: true })).undeclared).toEqual([]);
		expect(
			await payload.findGlobal({ slug: "banner", overrideAccess: true }),
		).toMatchObject({ message: "Still here" });
	});
});

describe("what the seed knows about documents a run does not declare", () => {
	/* Without its record the restored page would be reported as `unowned`. */
	it("survives while the document is in the trash", async () => {
		const seeds = (title: string) =>
			content(async (ctx) => {
				await ctx.doc("pages", { slug: "/restored", title });
			});

		await run(seeds("First"));

		const { id } = await findOne(payload, "pages", {
			slug: { equals: "/restored" },
		});

		await edit(payload, "pages", id, { deletedAt: new Date().toISOString() });
		await run(nothing);
		await payload.update({
			collection: "pages",
			id,
			data: { deletedAt: null },
			trash: true,
			overrideAccess: true,
		});

		const { events } = await run(seeds("Second"));

		expect(events).toEqual([
			expect.objectContaining({ key: "/restored", reason: "edited" }),
		]);
	});

	it("still finds an upload a person replaced, after a run without its unit", async () => {
		const file = writePixelFile("unit-b.png");
		const unitA = tags("unit a");
		const unitB = (alt: string): DummySeed =>
			defineDummySeed({
				id: "unit-b",
				run: async (ctx) => {
					await ctx.upload("media", file, { alt });
					await ctx.doc("posts", {
						title: "Shows the upload of unit b",
						hero: ctx.ref("media", "unit-b.png"),
					});
				},
			});

		await run([...unitA, unitB("Seeded")]);

		const { id } = await findOne(payload, "media", {
			alt: { equals: "Seeded" },
		});

		await payload.update({
			collection: "media",
			id,
			data: {},
			filePath: writePixelFile("by-a-person.png"),
			overrideAccess: true,
		});
		await run(unitA);

		const { events } = await run([...unitA, unitB("Seeded again")]);

		expect(await findAll(payload, "media")).toEqual([
			expect.objectContaining({ id, alt: "Seeded" }),
		]);
		expect(
			await findOne(payload, "posts", {
				title: { equals: "Shows the upload of unit b" },
			}),
		).toMatchObject({ hero: id });
		expect(events).toContainEqual(
			expect.objectContaining({ key: "unit-b.png", reason: "edited" }),
		);
	});

	it("lets a changed global land after a run without its unit", async () => {
		const global = (message: string): DummySeed =>
			defineDummySeed({
				id: "global",
				run: async (ctx) => {
					await ctx.global("banner", { message });
				},
			});

		await run([global("First")], { force: true });
		await run(nothing);

		const { writes } = await run([global("Second")]);

		expect(writes("banner")).toMatchObject({ updated: 1 });
		expect(
			await payload.findGlobal({ slug: "banner", overrideAccess: true }),
		).toMatchObject({ message: "Second" });
	});
});

describe("prune together with only", () => {
	it("is refused and deletes nothing", async () => {
		await run(tags("refused kept", "refused dropped"));

		await expect(
			run(tags("refused kept"), { prune: true, only: ["content"] }),
		).rejects.toThrow(/prune cannot be combined with only/);
		expect(await tagNames("refused")).toEqual([
			"refused dropped",
			"refused kept",
		]);
	});

	it("does not report what the seeds left out may declare", async () => {
		const other = content(async (ctx) => {
			await ctx.doc("tags", { name: "only b" });
		}, "other");

		await run([...tags("only a"), ...other]);

		const { undeclared } = await run([...tags("only a"), ...other], {
			only: ["content"],
		});

		expect(undeclared).toEqual([]);
	});
});
