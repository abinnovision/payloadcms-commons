import { readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	bootPayload,
	cleanScratch,
	edit,
	findAll,
	findOne,
	writePixelFile,
} from "./helpers/payload.js";
import { defineDummySeed } from "../../src/define-seed.js";
import { call, doc, global, upload } from "../../src/entries.js";
import { localized } from "../../src/localized.js";
import { polyRef, ref } from "../../src/ref.js";
import { runDummySeeds } from "../../src/run.js";
import { content } from "../builders/seeds.js";
import { MEDIA_DIR } from "../fixtures/collections.js";

import type { DummyWriteEvent } from "../../src/reporter.js";
import type { DummyRunOptions, DummySeed } from "../../src/types.js";
import type { CollectionConfig, Payload } from "payload";

/** Two fields together identify it, one of them a relationship. */
const rounds: CollectionConfig = {
	slug: "rounds",
	fields: [
		{ name: "season", type: "relationship", relationTo: "tags" },
		{ name: "number", type: "number" },
		{ name: "note", type: "text" },
	],
};

/** Its hook creates a tag of the same name. */
const leagues: CollectionConfig = {
	slug: "leagues",
	fields: [{ name: "name", type: "text", unique: true }],
	hooks: {
		afterChange: [
			async ({ doc: league, operation, req }) => {
				if (operation === "create") {
					await req.payload.create({
						collection: "tags",
						data: { name: (league as { name: string }).name },
						overrideAccess: true,
						req,
					});
				}
			},
		],
	},
};

const roundKey: Partial<DummyRunOptions> = {
	naturalKeys: { rounds: ["season", "number"] },
};

const COLLECTIONS = [
	"ambiguous",
	"authors",
	"books",
	"leagues",
	"media",
	"pages",
	"posts",
	"rounds",
	"snippets",
	"tags",
	"untimed",
];
const GLOBALS = ["banner", "menus", "routes", "site-settings"];

let payload: Payload;

beforeAll(async () => {
	({ payload } = await bootPayload({
		key: "plan",
		collections: [leagues, rounds],
	}));
});

afterAll(async () => {
	cleanScratch();
	rmSync(MEDIA_DIR, { recursive: true, force: true });
	await payload.destroy();
});

/* All a run could write: documents with their dates, globals, files, records. */
const everything = async (): Promise<unknown> => {
	const keys = (await payload.kv.keys()).sort();

	return {
		documents: await Promise.all(
			COLLECTIONS.map((it) => findAll(payload, it, {}, "all")),
		),
		globals: await Promise.all(
			GLOBALS.map((slug) =>
				payload.findGlobal({
					slug,
					locale: "all",
					depth: 0,
					overrideAccess: true,
				}),
			),
		),
		versions: await payload.countVersions({
			collection: "pages",
			overrideAccess: true,
		}),
		files: readdirSync(MEDIA_DIR),
		records: await Promise.all(
			keys.map(async (key) => [key, await payload.kv.get(key)]),
		),
	};
};

/* What a run or a plan of these seeds tells its reporter, and its tally. */
const observe = async (
	seeds: readonly DummySeed[],
	options: Partial<DummyRunOptions>,
) => {
	const wrote: DummyWriteEvent[] = [];
	const planned: DummyWriteEvent[] = [];
	const undeclared: unknown[] = [];
	const called: string[] = [];
	const warnings: string[] = [];
	const { writes } = await runDummySeeds({
		payload,
		seeds,
		...options,
		reporter: {
			wrote: (event) => wrote.push(event),
			planned: (event) => planned.push(event),
			undeclared: (event) => undeclared.push(event),
			called: ({ name }) => called.push(name),
			warned: ({ message }) => warnings.push(message),
		},
	});

	return { wrote, planned, undeclared, called, warnings, writes };
};

/* A run says "deferred" for either, and its tally tells which one it was. */
const landed = ({ action, ...event }: DummyWriteEvent): unknown => ({
	...event,
	action:
		action === "deferred"
			? (expect.stringMatching(/^(created|updated)$/) as unknown)
			: action,
});

/*
 * Plans the seeds, checks that nothing changed, runs them for real and checks
 * that the run did what the plan said. Answers the plan.
 */
const planThenRun = async (
	seeds: readonly DummySeed[],
	options: Partial<DummyRunOptions> = {},
): Promise<Awaited<ReturnType<typeof observe>>> => {
	const before = await everything();
	const plan = await observe(seeds, { ...options, plan: true });

	expect(await everything()).toEqual(before);
	expect(plan.wrote).toEqual([]);

	const run = await observe(seeds, options);

	expect(plan.planned).toEqual(run.wrote.map(landed));
	expect(plan.writes).toEqual(run.writes);
	expect(plan.undeclared).toEqual(run.undeclared);
	expect(plan.warnings).toEqual(run.warnings);

	return plan;
};

const actionsOf = (
	{ planned }: Awaited<ReturnType<typeof observe>>,
	slug?: string,
): string[] =>
	planned
		.filter((it) => slug === undefined || it.slug === slug)
		.map((it) => `${it.action} ${it.key}`);

const bySlug = (slug: string) => ({ slug: { equals: slug } });

describe("a plan of documents that do not exist yet", () => {
	const file = writePixelFile("planned.png");
	const seeds = (title: string) => [
		...content(
			() => [
				doc("tags", { name: "Planned" }),
				doc(
					"pages",
					localized((t) => ({
						slug: "/planned",
						title: t({ en: title, de: "Geplant" }),
					})),
				),
				/* A forward ref, one to an earlier entry and one to an upload. */
				doc("posts", {
					title: "Planned",
					tags: [ref("tags", "Planned")],
					related: [polyRef("pages", "/planned/later")],
					hero: ref("media", "planned.png"),
				}),
				/* Its key names a document that has no id yet. */
				doc("rounds", { season: ref("tags", "Planned"), number: 1 }),
				global("banner", { message: title }),
			],
			"first",
		),
		...content(
			() => [
				upload("media", file, { alt: "Planned" }),
				doc("pages", { slug: "/planned/later", title: "Later" }),
				doc("posts", {
					title: "Refers to a round",
					tags: [ref("tags", "Planned")],
				}),
			],
			"second",
		),
	];

	it("creates them, and replays the call with a forward ref", async () => {
		const plan = await planThenRun(seeds("First"), roundKey);

		expect(actionsOf(plan)).toEqual([
			"created Planned",
			"created /planned",
			"created Planned",
			'created [["tags","Planned"],1]',
			"created banner",
			"created planned.png",
			"created /planned/later",
			"created Refers to a round",
			"updated Planned",
		]);
	});

	it("leaves them unchanged once they were written", async () => {
		const plan = await planThenRun(seeds("First"), roundKey);

		expect(new Set(plan.planned.map((it) => it.action))).toEqual(
			new Set(["unchanged"]),
		);
	});

	it("writes only what the seed changed", async () => {
		const plan = await planThenRun(seeds("Second"), roundKey);

		expect(
			plan.planned
				.filter((it) => it.action !== "unchanged")
				.map((it) => `${it.action} ${it.key}`),
		).toEqual(["updated /planned", "updated banner"]);
	});
});

describe("a plan over what other people did", () => {
	it("keeps what a run keeps, for the same reasons, until force", async () => {
		const seeds = (title: string) =>
			content(() => [
				doc("pages", { slug: "/plan-edited", title }),
				doc("pages", { slug: "/plan-trashed", title }),
				doc("pages", { slug: "/plan-theirs", title }),
				doc("pages", { slug: "/plan-option", title }, { keepIfExists: true }),
				global("site-settings", { title }),
			]);

		await payload.create({
			collection: "pages",
			data: { slug: "/plan-theirs", title: "Theirs", _status: "published" },
			overrideAccess: true,
		});
		await runDummySeeds({ payload, seeds: seeds("First") });

		const edited = await findOne(payload, "pages", bySlug("/plan-edited"));
		const trashed = await findOne(payload, "pages", bySlug("/plan-trashed"));

		await edit(payload, "pages", edited.id, { title: "By a person" });
		await edit(payload, "pages", trashed.id, {
			deletedAt: new Date().toISOString(),
		});
		await payload.updateGlobal({
			slug: "site-settings",
			data: { tagline: "By a person" },
			overrideAccess: true,
		});

		const plan = await planThenRun(seeds("Second"));

		expect(plan.planned.map((it) => `${it.key} ${it.reason ?? ""}`)).toEqual([
			"/plan-edited edited",
			"/plan-trashed trashed",
			"/plan-theirs unowned",
			"/plan-option option",
			"site-settings edited",
		]);

		const forced = await planThenRun(seeds("Second"), { force: true });

		expect(actionsOf(forced)).toEqual([
			"updated /plan-edited",
			"skipped /plan-trashed",
			"updated /plan-theirs",
			"skipped /plan-option",
			"updated site-settings",
		]);
	});

	it("writes an owned document whose deleted target it would recreate", async () => {
		const seeds = content(() => [
			doc("authors", { name: "Plan recreated" }),
			doc("books", {
				title: "Plan repaired",
				author: ref("authors", "Plan recreated"),
			}),
		]);

		await runDummySeeds({ payload, seeds });
		await payload.delete({
			collection: "authors",
			where: { name: { equals: "Plan recreated" } },
			overrideAccess: true,
		});

		expect(actionsOf(await planThenRun(seeds))).toEqual([
			"created Plan recreated",
			"updated Plan repaired",
		]);
	});

	it("finds a document under the slug a person gave it", async () => {
		const seeds = (title: string) =>
			content(() => [
				doc("pages", { slug: "/plan-before", title }),
				doc("posts", {
					title: "Links to a renamed page",
					related: [polyRef("pages", "/plan-before")],
				}),
			]);

		await runDummySeeds({ payload, seeds: seeds("First") });

		const page = await findOne(payload, "pages", bySlug("/plan-before"));

		await edit(payload, "pages", page.id, { slug: "/plan-after" });

		expect(actionsOf(await planThenRun(seeds("Second")))).toEqual([
			"skipped /plan-before",
			"unchanged Links to a renamed page",
		]);
	});

	it("creates a document under a key that force takes back from another", async () => {
		const first = content(() => [
			doc("pages", { slug: "/plan-old", title: "First" }),
		]);
		const both = content(() => [
			doc("pages", { slug: "/plan-old", title: "Second" }),
			doc("posts", {
				title: "Links to the new page",
				related: [polyRef("pages", "/plan-new")],
			}),
			doc("pages", { slug: "/plan-new", title: "New" }),
		]);

		await runDummySeeds({ payload, seeds: first });

		const page = await findOne(payload, "pages", bySlug("/plan-old"));

		await edit(payload, "pages", page.id, { slug: "/plan-new" });

		expect(actionsOf(await planThenRun(both, { force: true }))).toEqual([
			"updated /plan-old",
			"created Links to the new page",
			"created /plan-new",
			"updated Links to the new page",
		]);
	});

	it("takes along the record of a document whose naturalKeys entry changed", async () => {
		const seeds = (code: string) =>
			content(() => [
				doc("ambiguous", { code, label: "Plan label" }),
				doc("snippets", { key: "beside", body: code }),
			]);

		await runDummySeeds({
			payload,
			seeds: seeds("plan-1"),
			naturalKeys: { ambiguous: "code" },
		});

		const plan = await planThenRun(seeds("plan-2"), {
			naturalKeys: { ambiguous: "label" },
		});

		expect(actionsOf(plan)).toEqual(["updated Plan label", "updated beside"]);
	});

	it("keeps an edited global whose updatedAt did not move", async () => {
		const seeds = (collectionName: string) =>
			content(() => [global("routes", { entries: [{ collectionName }] })]);

		await runDummySeeds({ payload, seeds: seeds("First") });

		expect(actionsOf(await planThenRun(seeds("Second")))).toEqual([
			"updated routes",
		]);

		await payload.updateGlobal({
			slug: "routes",
			data: { entries: [{ collectionName: "By a person" }] },
			overrideAccess: true,
		});

		expect((await planThenRun(seeds("Third"))).planned).toEqual([
			expect.objectContaining({ key: "routes", reason: "edited" }),
		]);
	});

	it("finds the seed's own document next to a person's copy", async () => {
		const seeds = (note: string) =>
			content(() => [doc("rounds", { season: null, number: 7, note })]);

		await runDummySeeds({ payload, seeds: seeds("First"), ...roundKey });
		await payload.create({
			collection: "rounds",
			data: { number: 7, note: "By a person" },
			overrideAccess: true,
		});

		expect(actionsOf(await planThenRun(seeds("Second"), roundKey))).toEqual([
			"updated [null,7]",
		]);
	});

	it("creates a deleted document whose id somebody else's has now", async () => {
		const seeds = content(() => [doc("untimed", { name: "Plan deleted" })]);

		await runDummySeeds({ payload, seeds });

		const { id } = await findOne(payload, "untimed", {
			name: { equals: "Plan deleted" },
		});

		await payload.delete({ collection: "untimed", id, overrideAccess: true });

		const theirs = await payload.create({
			collection: "untimed",
			data: { name: "Plan newcomer" },
			overrideAccess: true,
		});

		expect(theirs.id).toBe(id);
		expect(actionsOf(await planThenRun(seeds))).toEqual([
			"created Plan deleted",
		]);
	});

	it("creates an upload named like the stored file of another one", async () => {
		const files = ["plan-cat.png", "plan-cat-1.png"].map((name) =>
			writePixelFile(name),
		);
		const seeds = (...paths: string[]) =>
			content(() => paths.map((it) => upload("media", it)));

		/* A file that is in the way makes Payload pick the next free name. */
		writeFileSync(path.join(MEDIA_DIR, "plan-cat.png"), "in the way");
		await runDummySeeds({ payload, seeds: seeds(...files.slice(0, 1)) });

		const before = await everything();
		const plan = await observe(seeds(...files), { plan: true });

		expect(await everything()).toEqual(before);
		expect(actionsOf(plan)).toEqual([
			"unchanged plan-cat.png",
			"created plan-cat-1.png",
		]);

		/* Only the run warns, because only Payload knows the name it picks. */
		expect((await observe(seeds(...files), {})).wrote).toEqual(plan.planned);
	});

	it("completes a call that an interrupted run left unfinished", async () => {
		const seeds = content(() => [
			doc(
				"books",
				{ title: "Plan unfinished", author: ref("authors", "Plan late") },
				{ keepIfExists: true },
			),
			doc("authors", { name: "Plan late" }),
		]);
		const boom = defineDummySeed({
			id: "boom",
			entries: () => [
				call("explode", () => Promise.reject(new Error("interrupted"))),
			],
		});

		await expect(
			runDummySeeds({ payload, seeds: [...seeds, boom] }),
		).rejects.toThrow("interrupted");

		expect(actionsOf(await planThenRun(seeds))).toEqual([
			"updated Plan unfinished",
			"unchanged Plan late",
		]);
	});
});

describe("a plan of two entries for the same document", () => {
	it("counts both, and the second one sees what the first would store", async () => {
		const same = localized((t) => ({
			slug: "/same",
			title: t({ en: "Same", de: "Gleich" }),
		}));
		const seeds = content(() => [
			/* A placeholder, the full document, and one that is kept away. */
			doc("pages", { slug: "/twice", title: "P" }, { keepIfExists: true }),
			doc("pages", { slug: "/twice", title: "Full" }),
			doc("pages", { slug: "/twice", title: "Not" }, { keepIfExists: true }),
			doc("pages", same),
			doc("pages", same),
			doc("snippets", { key: "twice" }),
			doc("snippets", { key: "twice", body: "1" }),
			doc("snippets", { key: "twice", body: "2" }, { keepIfExists: true }),
			global("menus", { items: [{ label: "One" }] }),
			global("menus", { items: [{ label: "Two" }] }),
		]);

		const first = await planThenRun(seeds);
		const second = await planThenRun(seeds);

		expect(actionsOf(first, "pages")).toEqual([
			"created /twice",
			"updated /twice",
			"skipped /twice",
			"created /same",
			"unchanged /same",
		]);
		expect(actionsOf(first, "snippets")).toEqual([
			"created twice",
			"updated twice",
			"skipped twice",
		]);
		expect(actionsOf(first, "menus")).toEqual([
			"created menus",
			"updated menus",
		]);
		expect(actionsOf(second, "pages")).toEqual([
			"skipped /twice",
			"unchanged /twice",
			"skipped /twice",
			"unchanged /same",
			"unchanged /same",
		]);
	});
});

describe("a plan of a document whose target it would write", () => {
	it("leaves it unchanged, also when the target sets its own date", async () => {
		const seeds = (title: string) =>
			content(() => [
				doc("pages", { slug: "/dated", title, createdAt: "2026-01-02" }),
				doc("pages", { slug: "/undated", title }),
				doc("posts", {
					title: "Dated",
					related: [polyRef("pages", "/dated")],
				}),
				doc("posts", {
					title: "Undated",
					related: [polyRef("pages", "/undated")],
				}),
			]);

		await runDummySeeds({ payload, seeds: seeds("First") });

		expect(actionsOf(await planThenRun(seeds("Second")))).toEqual([
			"updated /dated",
			"updated /undated",
			"unchanged Dated",
			"unchanged Undated",
		]);
	});
});

describe("a plan of undeclared documents", () => {
	const seeds = (...names: string[]) =>
		content(() => names.map((name) => doc("tags", { name })));

	it("reports them, and names with prune what would be deleted", async () => {
		await runDummySeeds({
			payload,
			seeds: seeds("Plan stays", "Plan goes", "Plan gone"),
		});
		await payload.delete({
			collection: "tags",
			where: { name: { equals: "Plan gone" } },
			overrideAccess: true,
		});

		const plain = await planThenRun(seeds("Plan stays"));

		expect(plain.undeclared).toContainEqual({ slug: "tags", key: "Plan goes" });
		expect(plain.undeclared).not.toContainEqual({
			slug: "tags",
			key: "Plan gone",
		});

		const pruned = await planThenRun(seeds("Plan stays"), { prune: true });

		expect(actionsOf(pruned, "tags")).toContain("deleted Plan goes");
		expect(pruned.undeclared).toEqual([]);
	});
});

describe("a plan of a ref that nothing satisfies", () => {
	it.each([
		{
			where: "the data",
			entry: doc("books", {
				title: "Plan mistyped",
				author: ref("authors", "Plan knwon"),
			}),
			message: /1 refs never resolved:.*authors:"Plan knwon".*has: Plan known/s,
		},
		{
			where: "the natural key",
			entry: doc("rounds", {
				season: ref("authors", "Plan knwon"),
				number: 9,
			}),
			message: /the natural key carries the ref authors:"Plan knwon"/,
		},
	])(
		"warns with the known keys for $where, and the run fails",
		async ({ entry, message }) => {
			const seeds = content(() => [
				doc("authors", { name: "Plan known" }),
				entry,
			]);
			const before = await everything();
			const plan = await observe(seeds, { ...roundKey, plan: true });

			expect(await everything()).toEqual(before);
			expect(plan.warnings.at(-1)).toMatch(
				/1 refs stay open.*authors:"Plan knwon".*has: Plan known/s,
			);
			await expect(observe(seeds, roundKey)).rejects.toThrow(message);
		},
	);
});

describe("a plan of refs to what a hook creates", () => {
	it("warns of each, and the run succeeds", async () => {
		const seeds = content(() => [
			doc("leagues", { name: "Plan league" }),
			doc("posts", {
				title: "Refers to a hooked tag",
				tags: [ref("tags", "Plan league")],
			}),
			doc("rounds", { season: ref("tags", "Plan league"), number: 2 }),
		]);
		const before = await everything();
		const plan = await observe(seeds, { ...roundKey, plan: true });

		expect(await everything()).toEqual(before);
		expect(plan.warnings).toEqual([
			expect.stringMatching(/natural key carries the ref tags:"Plan league"/),
			expect.stringMatching(/2 refs stay open.*unless a hook or a call/s),
		]);

		const run = await observe(seeds, roundKey);

		expect(plan.planned).toEqual(run.wrote);
		expect(run.warnings).toEqual([]);
	});
});

describe("a plan with a call", () => {
	const seeds = [
		...content(
			() => [
				call("import tags", async ({ payload: raw }) => {
					await raw.create({
						collection: "tags",
						data: { name: "Only a call writes this" },
						overrideAccess: true,
					});
				}),
			],
			"called",
		),
		...content(
			() => [
				doc("posts", {
					title: "Refers to an unplanned tag",
					tags: [ref("tags", "Only a call writes this")],
				}),
				doc("rounds", {
					season: ref("tags", "Only a call writes this"),
					number: 1,
				}),
			],
			"declared",
		),
	];

	it("names it without running it, and plans everything else", async () => {
		await runDummySeeds({
			payload,
			seeds: content(() => [doc("tags", { name: "Declared once" })]),
		});

		const before = await everything();
		const plan = await observe(seeds, { ...roundKey, plan: true });

		expect(await everything()).toEqual(before);
		expect(plan.called).toEqual(["import tags"]);
		expect(plan.undeclared).toContainEqual({
			slug: "tags",
			key: "Declared once",
		});
		expect(plan.warnings).toEqual([
			expect.stringContaining("the natural key carries the ref"),
			expect.stringMatching(
				/2 refs stay open.*unless a hook or a call.*tags:"Only a call writes this"/s,
			),
			expect.stringContaining("a call may still name documents"),
		]);

		const run = await observe(seeds, roundKey);

		expect(plan.planned).toEqual(run.wrote);
		expect(run.called).toEqual(plan.called);
	});
});
