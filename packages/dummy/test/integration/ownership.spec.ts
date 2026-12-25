import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	bootPayload,
	edit,
	findOne,
	recorder,
	storedState,
} from "./helpers/payload.js";
import { defineDummySeed } from "../../src/define-seed.js";
import { runDummySeeds } from "../../src/run.js";
import { content } from "../builders/seeds.js";

import type { DummyRunOptions, DummySeed } from "../../src/types.js";
import type { CollectionConfig, GlobalConfig, Payload } from "payload";

/** Rows every locale shares, with a localized label in each. */
const guides: CollectionConfig = {
	slug: "guides",
	fields: [
		{ name: "name", type: "text", required: true, unique: true, index: true },
		{
			name: "steps",
			type: "array",
			fields: [
				{ name: "label", type: "text", localized: true },
				{ name: "minutes", type: "number" },
			],
		},
	],
};

/** Saved by the hook of `sales` and never by a person. */
const counters: CollectionConfig = {
	slug: "counters",
	fields: [
		{ name: "name", type: "text", required: true, unique: true, index: true },
		{ name: "label", type: "text" },
		{ name: "count", type: "number", defaultValue: 0 },
	],
};

const sales: CollectionConfig = {
	slug: "sales",
	fields: [
		{ name: "name", type: "text", required: true, unique: true, index: true },
		{ name: "counter", type: "text" },
		{ name: "amount", type: "number" },
	],
	hooks: {
		afterChange: [
			async ({ doc, req }) => {
				const sale = doc as { counter: string; amount: number };

				await req.payload.update({
					collection: "counters",
					where: { name: { equals: sale.counter } },
					data: { count: sale.amount },
					overrideAccess: true,
					req,
				});

				return doc as Record<string, unknown>;
			},
		],
	},
};

/** Every value is in the locales table, so its row holds nothing but dates. */
const mottos: CollectionConfig = {
	slug: "mottos",
	fields: [
		{ name: "name", type: "text", unique: true, localized: true },
		{ name: "text", type: "text", localized: true },
	],
};

/* Without transactions, a row stays when the hook after it throws. */
let broken = false;
const breakable = {
	afterChange: [
		() => {
			if (broken) {
				throw new Error("the hook failed");
			}
		},
	],
};

const alerts: CollectionConfig = {
	slug: "alerts",
	fields: [
		{ name: "name", type: "text", required: true, unique: true, index: true },
		{ name: "text", type: "text", localized: true },
	],
	hooks: breakable,
};

/** The same for a global, whose `updatedAt` no save moves. */
const alertList: GlobalConfig = {
	slug: "alert-list",
	fields: [
		{
			name: "alerts",
			type: "array",
			fields: [{ name: "text", type: "text" }],
		},
	],
	hooks: breakable,
};

/** Its hook creates a snippet of the same name, which the seed declares too. */
const topics: CollectionConfig = {
	slug: "topics",
	fields: [
		{ name: "name", type: "text", required: true, unique: true, index: true },
	],
	hooks: {
		afterChange: [
			async ({ doc, operation, req }) => {
				if (operation === "create") {
					await req.payload.create({
						collection: "snippets",
						data: { key: (doc as { name: string }).name, body: "By the hook" },
						overrideAccess: true,
						req,
					});
				}
			},
		],
	},
};

let payload: Payload;

beforeAll(async () => {
	({ payload } = await bootPayload({
		key: "ownership",
		collections: [guides, counters, sales, mottos, alerts, topics],
		globals: [alertList],
	}));
});

afterAll(async () => {
	await payload.destroy();
});

/* A run together with what it reported. */
const run = async (
	seeds: readonly DummySeed[],
	options: Partial<DummyRunOptions> = {},
): Promise<
	Pick<ReturnType<typeof recorder>, "events" | "warnings"> & {
		writes: (slug: string) => unknown;
	}
> => {
	const { reporter, events, warnings } = recorder();
	const result = await runDummySeeds({ payload, seeds, reporter, ...options });

	return { events, warnings, writes: (slug) => result.writes.get(slug) };
};

const page = (slug: string) =>
	findOne(payload, "pages", { slug: { equals: slug } });

const pageSeed = (
	slug: string,
	title: string,
	heading = "Seeded",
): readonly DummySeed[] =>
	content(async (ctx) => {
		await ctx.doc("pages", {
			slug,
			title,
			layout: [{ blockType: "card", heading }],
		});
	});

const reported = (key: string, reason: string): unknown =>
	expect.objectContaining({ key, action: "skipped", reason });

describe("a document nobody touched", () => {
	it("is not written by an identical run", async () => {
		const seeds = content(async (ctx) => {
			await ctx.doc(
				"pages",
				{
					slug: "/identical",
					title: "Home",
					layout: [
						{
							blockType: "card",
							heading: "Self",
							link: ctx.ref("pages", "/identical"),
						},
					],
				},
				{ locales: { de: { title: "Start" } } },
			);
		});
		const snapshot = async (): Promise<unknown> => {
			const stored = await page("/identical");
			const versions = await payload.findVersions({
				collection: "pages",
				where: { parent: { equals: stored.id } },
				overrideAccess: true,
			});

			return { stored, versions: versions.totalDocs };
		};

		await run(seeds);

		const before = await snapshot();
		const { events, writes } = await run(seeds);

		expect(await snapshot()).toEqual(before);
		expect(writes("pages")).toMatchObject({ unchanged: 1, updated: 0 });
		expect(events).toEqual([
			{
				kind: "collection",
				slug: "pages",
				key: "/identical",
				action: "unchanged",
			},
		]);
	});
});

describe("a document a person edited", () => {
	it("is kept and reported on every run, until force writes it", async () => {
		const changed = pageSeed("/edited", "Seeded", "Second");

		await run(pageSeed("/edited", "Seeded", "First"));
		await edit(payload, "pages", (await page("/edited")).id, {
			title: "By a person",
		});

		for (const attempt of [1, 2]) {
			// eslint-disable-next-line no-await-in-loop -- one run after the other
			const { events } = await run(changed);

			expect(events, `run ${String(attempt)}`).toEqual([
				expect.objectContaining({
					key: "/edited",
					action: "skipped",
					reason: "edited",
					outdated: true,
				}),
			]);
		}

		expect(await page("/edited")).toMatchObject({
			title: "By a person",
			layout: [{ heading: "First" }],
		});

		await run(changed, { force: true });

		expect(await page("/edited")).toMatchObject({
			title: "Seeded",
			layout: [{ heading: "Second" }],
		});

		/* Owned again, so the next change lands without force. */
		const { writes } = await run(pageSeed("/edited", "Seeded", "Third"));

		expect(writes("pages")).toMatchObject({ updated: 1 });
	});

	it("is kept and reported while the seed has not changed", async () => {
		await run(pageSeed("/quiet", "Seeded"));
		await edit(payload, "pages", (await page("/quiet")).id, {
			title: "By a person",
		});

		const { events, writes } = await run(pageSeed("/quiet", "Seeded"));

		expect(writes("pages")).toMatchObject({ unchanged: 0, skipped: 1 });
		expect(events).toEqual([reported("/quiet", "edited")]);
		expect(events).not.toEqual([expect.objectContaining({ outdated: true })]);
		expect((await page("/quiet"))["title"]).toBe("By a person");
	});

	it("keeps a translation added to a row the seed shares", async () => {
		const seeds = (minutes: number) =>
			content(async (ctx) => {
				await ctx.doc("guides", {
					name: "Translated",
					steps: [{ label: "Go", minutes }],
				});
			});
		const where = { name: { equals: "Translated" } };

		await run(seeds(1));

		const guide = await findOne(payload, "guides", where);
		const [step] = guide["steps"] as { id: string }[];

		await edit(
			payload,
			"guides",
			guide.id,
			{ steps: [{ id: step?.id, label: "Los", minutes: 1 }] },
			{ locale: "de" },
		);
		await run(seeds(2));

		expect(await findOne(payload, "guides", where, "de")).toMatchObject({
			steps: [{ label: "Los" }],
		});
		expect(await findOne(payload, "guides", where, "en")).toMatchObject({
			steps: [{ label: "Go" }],
		});
	});

	it.each([
		{ slug: "/drafted", locale: "en" },
		{ slug: "/drafted-de", locale: "de" },
	])("keeps a pending draft in $locale the latest version", async (args) => {
		const { slug, locale } = args;

		await run(pageSeed(slug, "Published"));

		const { id } = await page(slug);

		await edit(
			payload,
			"pages",
			id,
			{ title: "Drafted" },
			{ draft: true, locale },
		);

		const { events } = await run(pageSeed(slug, "Seeded again"));
		const latest = await payload.findByID({
			collection: "pages",
			id,
			draft: true,
			locale,
			overrideAccess: true,
		});

		expect(latest["title"]).toBe("Drafted");
		expect((await page(slug))["title"]).toBe("Published");
		expect(events).toEqual([reported(slug, "edited")]);
	});

	it("keeps an edit made after a failed run, once the seed changes later", async () => {
		const seeds = pageSeed("/after-failure", "Seeded");

		await expect(
			run([
				...seeds,
				defineDummySeed({
					id: "boom",
					run: () => Promise.reject(new Error("seed exploded")),
				}),
			]),
		).rejects.toThrow("seed exploded");
		await edit(payload, "pages", (await page("/after-failure")).id, {
			title: "By a person",
		});
		await run(seeds);

		const { events } = await run(pageSeed("/after-failure", "Changed"));

		expect((await page("/after-failure"))["title"]).toBe("By a person");
		expect(events).toEqual([reported("/after-failure", "edited")]);
	});
});

describe("a document whose fields are all localized", () => {
	const motto = (name: string, text: string): readonly DummySeed[] =>
		content(async (ctx) => {
			await ctx.doc("mottos", { name, text });
		});
	const stored = (name: string) =>
		findOne(payload, "mottos", { name: { equals: name } });

	it("follows a changed seed while nobody edited it", async () => {
		await run(motto("Followed", "First"));

		const { writes } = await run(motto("Followed", "Second"));

		expect((await stored("Followed"))["text"]).toBe("Second");
		expect(writes("mottos")).toMatchObject({ updated: 1 });
	});

	it("is kept and reported once a person edited it", async () => {
		await run(motto("Edited", "First"));
		await edit(payload, "mottos", (await stored("Edited")).id, {
			text: "By a person",
		});

		const { events } = await run(motto("Edited", "Second"));

		expect((await stored("Edited"))["text"]).toBe("By a person");
		expect(events).toEqual([reported("Edited", "edited")]);
	});
});

describe("a document a person created", () => {
	it("is kept when its date is in the future", async () => {
		await payload.create({
			collection: "snippets",
			data: {
				key: "dated",
				body: "By a person",
				createdAt: new Date(Date.now() + 86_400_000).toISOString(),
			},
			overrideAccess: true,
		});

		const { events } = await run(
			content(async (ctx) => {
				await ctx.doc("snippets", { key: "dated", body: "Seeded" });
			}),
		);

		expect(events).toEqual([reported("dated", "unowned")]);
	});

	it("is kept and reported, until force takes it over", async () => {
		await payload.create({
			collection: "snippets",
			data: { key: "by-hand", body: "By a person" },
			overrideAccess: true,
		});

		const seeds = (body: string) =>
			content(async (ctx) => {
				await ctx.doc("snippets", { key: "by-hand", body });
			});
		const where = { key: { equals: "by-hand" } };
		const { events } = await run(seeds("Seeded"));

		expect(events).toEqual([reported("by-hand", "unowned")]);
		expect((await findOne(payload, "snippets", where))["body"]).toBe(
			"By a person",
		);

		await run(seeds("Seeded"), { force: true });
		await run(seeds("Seeded again"));

		expect((await findOne(payload, "snippets", where))["body"]).toBe(
			"Seeded again",
		);
	});

	it("is theirs in place of a seeded one they deleted", async () => {
		const seeds = (body: string) =>
			content(async (ctx) => {
				await ctx.doc("snippets", { key: "replaced", body });
			});
		const where = { key: { equals: "replaced" } };

		await run(seeds("Seeded"));

		const { id } = await findOne(payload, "snippets", where);

		await payload.delete({ collection: "snippets", id, overrideAccess: true });

		const theirs = await payload.create({
			collection: "snippets",
			data: { key: "replaced", body: "By a person" },
			overrideAccess: true,
		});

		/* SQLite hands out the same id again, so only `createdAt` tells them apart. */
		expect(theirs.id).toBe(id);

		const { events } = await run(seeds("Changed"));

		expect((await findOne(payload, "snippets", where))["body"]).toBe(
			"By a person",
		);
		expect(events).toEqual([reported("replaced", "unowned")]);
	});

	it("is not taken for a seeded one whose id it was given", async () => {
		const seeds = content(async (ctx) => {
			await ctx.doc("snippets", { key: "deleted", body: "Seeded" });
		});

		await run(seeds);

		const { id } = await findOne(payload, "snippets", {
			key: { equals: "deleted" },
		});

		await payload.delete({ collection: "snippets", id, overrideAccess: true });

		const theirs = await payload.create({
			collection: "snippets",
			data: { key: "newcomer", body: "By a person" },
			overrideAccess: true,
		});

		expect(theirs.id).toBe(id);

		const { writes } = await run(seeds);

		expect(writes("snippets")).toMatchObject({ created: 1, skipped: 0 });
		expect(
			await findOne(payload, "snippets", { id: { equals: id } }),
		).toMatchObject({ key: "newcomer", body: "By a person" });
	});

	it("is still kept by a keep option under force", async () => {
		await payload.create({
			collection: "snippets",
			data: { key: "guarded", body: "By a person" },
			overrideAccess: true,
		});

		const { events } = await run(
			content(async (ctx) => {
				await ctx.doc(
					"snippets",
					{ key: "guarded", body: "Seeded" },
					{ keepIfSet: "body" },
				);
			}),
			{ force: true },
		);

		expect(events).toEqual([reported("guarded", "option")]);
	});
});

describe("a document saved by the run itself", () => {
	const counter = (name: string, label: string): DummySeed =>
		defineDummySeed({
			id: "counters",
			run: async (ctx) => {
				await ctx.doc("counters", { name, label });
			},
		});
	const sale = (name: string, amount: number): DummySeed =>
		defineDummySeed({
			id: "sales",
			run: async (ctx) => {
				await ctx.doc("sales", { name, counter: name, amount });
			},
		});

	it.each([
		{
			when: "before its own unit",
			name: "Hook first",
			second: (name: string) => [sale(name, 2), counter(name, "First")],
			only: undefined,
		},
		{
			when: "after its own unit",
			name: "Hook last",
			second: (name: string) => [counter(name, "First"), sale(name, 2)],
			only: undefined,
		},
		{
			when: "without its own unit, under only",
			name: "Hook alone",
			second: (name: string) => [counter(name, "First"), sale(name, 2)],
			only: ["sales"],
		},
	])("stays the seed's when a hook saves it $when", async (args) => {
		const { name, second, only } = args;

		await run([counter(name, "First"), sale(name, 1)]);
		await run(second(name), { only });

		const where = { name: { equals: name } };

		expect(await findOne(payload, "counters", where)).toMatchObject({
			count: 2,
		});

		const { writes } = await run([counter(name, "Second"), sale(name, 2)]);

		expect(writes("counters")).toMatchObject({ updated: 1, skipped: 0 });
		expect((await findOne(payload, "counters", where))["label"]).toBe("Second");
	});

	it("stays the seed's when a unit updates it through ctx.payload", async () => {
		const seeds = (label: string) =>
			content(async (ctx) => {
				const id = await ctx.doc("counters", { name: "Raw", label });

				await ctx.payload.update({
					collection: "counters",
					id,
					data: { count: 7 },
					overrideAccess: true,
				});
			});

		await run(seeds("First"));
		await run(seeds("First"));

		const { writes } = await run(seeds("Second"));

		expect(writes("counters")).toMatchObject({ updated: 1, skipped: 0 });
	});
});

describe("a document a hook of the run created", () => {
	it("takes the seed's data and is owned from then on", async () => {
		const seeds = (body: string) =>
			content(async (ctx) => {
				await ctx.doc("topics", { name: "Hooked topic" });
				await ctx.doc("snippets", { key: "Hooked topic", body });
			});
		const where = { key: { equals: "Hooked topic" } };

		const first = await run(seeds("First"));

		expect((await findOne(payload, "snippets", where))["body"]).toBe("First");
		expect(first.writes("snippets")).toMatchObject({ updated: 1, skipped: 0 });

		await run(seeds("Second"));

		expect((await findOne(payload, "snippets", where))["body"]).toBe("Second");
	});
});

describe("a document whose target a person deleted", () => {
	const seeds = (author: string, book: string) =>
		content(async (ctx) => {
			await ctx.doc("authors", { name: author });
			await ctx.doc("books", {
				title: book,
				author: ctx.ref("authors", author),
			});
		});

	it.each([
		{ which: "the same id", name: "Reused", later: [], reused: true },
		{
			which: "a new id",
			name: "Renumbered",
			/* A later row keeps SQLite from handing out the deleted one's id. */
			later: ["After Renumbered"],
			reused: false,
		},
	])("points at the recreated one with $which", async (args) => {
		const { name, later, reused } = args;

		await run(seeds(name, `By ${name}`));

		const where = { name: { equals: name } };
		const before = await findOne(payload, "authors", where);

		await Promise.all(
			later.map((it) =>
				payload.create({
					collection: "authors",
					data: { name: it },
					overrideAccess: true,
				}),
			),
		);
		await payload.delete({
			collection: "authors",
			id: before.id,
			overrideAccess: true,
		});
		await run(seeds(name, `By ${name}`));

		const after = await findOne(payload, "authors", where);
		const book = await findOne(payload, "books", {
			title: { equals: `By ${name}` },
		});

		expect(after.id === before.id).toBe(reused);
		expect(book["author"]).toBe(after.id);
	});
});

describe("a call that failed", () => {
	it("fails again on an identical run while its ref is mistyped", async () => {
		const seeds = content(async (ctx) => {
			await ctx.doc("authors", { name: "Known" });
			await ctx.doc("books", {
				title: "Mistyped twice",
				author: ctx.ref("authors", "Knwon"),
			});
		});

		await expect(run(seeds)).rejects.toThrow(/authors:"Knwon"/);
		await expect(run(seeds)).rejects.toThrow(/authors:"Knwon"/);
	});

	it("is written without force once its locale rows are corrected", async () => {
		const seeds = (de: { label: string }[]) =>
			content(async (ctx) => {
				await ctx.doc(
					"guides",
					{ name: "Miscounted", steps: [{ label: "One" }, { label: "Two" }] },
					{ locales: { de: { steps: de } } },
				);
			});

		await expect(run(seeds([{ label: "Eins" }]))).rejects.toThrow(
			/locale "de" has 1 rows at "steps"/,
		);

		const { writes } = await run(seeds([{ label: "Eins" }, { label: "Zwei" }]));

		expect(writes("guides")).toMatchObject({ updated: 1, skipped: 0 });
		expect(
			await findOne(
				payload,
				"guides",
				{ name: { equals: "Miscounted" } },
				"de",
			),
		).toMatchObject({ steps: [{ label: "Eins" }, { label: "Zwei" }] });
	});

	it("is reported as unfinished when keepIfExists hides its correction", async () => {
		const seeds = (author: string) =>
			content(async (ctx) => {
				await ctx.doc("authors", { name: "Kept author" });
				await ctx.doc(
					"books",
					{ title: "Half kept", author: ctx.ref("authors", author) },
					{ keepIfExists: true },
				);
			});

		await expect(run(seeds("Kept athor"))).rejects.toThrow(/never resolved/);

		const { events, warnings } = await run(seeds("Kept author"));

		expect(events).toContainEqual(reported("Half kept", "option"));
		expect(warnings).toEqual([
			expect.stringMatching(/books "Half kept" is missing refs or locales/),
		]);
		expect(
			await findOne(payload, "books", { title: { equals: "Half kept" } }),
		).toMatchObject({ author: null });
	});
});

describe("a write whose hook threw after the row was stored", () => {
	const alert = (name: string, text: string): readonly DummySeed[] =>
		content(async (ctx) => {
			await ctx.doc(
				"alerts",
				{ name, text },
				{ locales: { de: { text: `${text} (de)` } } },
			);
		});
	const alerted = (text: string): readonly DummySeed[] =>
		content(async (ctx) => {
			await ctx.global("alert-list", { alerts: [{ text }] });
		});
	const textIn = async (name: string, locale: string): Promise<unknown> =>
		(await findOne(payload, "alerts", { name: { equals: name } }, locale))[
			"text"
		];
	const failOnce = async (seeds: readonly DummySeed[]): Promise<void> => {
		broken = true;

		try {
			await expect(run(seeds)).rejects.toThrow("the hook failed");
		} finally {
			broken = false;
		}
	};

	it("is completed by the next run when it created the document", async () => {
		await failOnce(alert("Created", "First"));

		expect(await textIn("Created", "en")).toBe("First");

		const { writes } = await run(alert("Created", "First"));

		expect(await textIn("Created", "de")).toBe("First (de)");
		expect(writes("alerts")).toMatchObject({ updated: 1, skipped: 0 });
	});

	it("is completed by the next run when it updated the document", async () => {
		await run(alert("Updated", "First"));
		await failOnce(alert("Updated", "Second"));

		expect(await textIn("Updated", "en")).toBe("Second");

		await run(alert("Updated", "Second"));

		expect(await textIn("Updated", "de")).toBe("Second (de)");
	});

	it("is undone by the next run when the seed was reverted", async () => {
		await run(alert("Reverted", "First"));
		await failOnce(alert("Reverted", "Second"));
		await run(alert("Reverted", "First"));

		expect(await textIn("Reverted", "en")).toBe("First");
	});

	it("is undone in a global whose updatedAt does not tell", async () => {
		await run(alerted("First"));
		await failOnce(alerted("Second"));
		await run(alerted("First"));

		expect(
			await payload.findGlobal({ slug: "alert-list", overrideAccess: true }),
		).toMatchObject({ alerts: [{ text: "First" }] });
	});

	it("leaves the document a person's when the write was refused", async () => {
		const seeds = (featuredBook: number | string | null) =>
			content(async (ctx) => {
				await ctx.doc("authors", { name: "Refused", featuredBook });
			});

		await payload.create({
			collection: "authors",
			data: { name: "Refused" },
			overrideAccess: true,
		});

		await expect(run(seeds("no id"), { force: true })).rejects.toThrow(
			/authors "Refused": validation failed, featuredBook/,
		);

		const { events } = await run(seeds(null));

		expect(events).toEqual([reported("Refused", "unowned")]);
	});
});

describe("a collection without timestamps", () => {
	it("does not take a person's document for a deleted one with the same id", async () => {
		const seed = (name: string, note: string) =>
			content(async (ctx) => {
				await ctx.doc("untimed", { name, note });
			}, name);
		const stored = (name: string) =>
			findOne(payload, "untimed", { name: { equals: name } });

		await run(seed("Deleted", "Seeded"));

		const { id } = await stored("Deleted");

		await payload.delete({ collection: "untimed", id, overrideAccess: true });

		const theirs = await payload.create({
			collection: "untimed",
			data: { name: "Newcomer", note: "By a person" },
			overrideAccess: true,
		});

		expect(theirs.id).toBe(id);

		const { events } = await run([
			...seed("Newcomer", "Seeded"),
			...seed("Deleted", "Seeded"),
		]);

		expect(await stored("Newcomer")).toMatchObject({ id, note: "By a person" });
		expect((await stored("Deleted")).id).not.toBe(id);
		expect(events).toEqual([
			reported("Newcomer", "unowned"),
			expect.objectContaining({ key: "Deleted", action: "created" }),
		]);
	});

	it("follows the seed over an edit, because nothing shows there was one", async () => {
		const seeds = (note: string) =>
			content(async (ctx) => {
				await ctx.doc("untimed", { name: "Untimed", note });
			});
		const where = { name: { equals: "Untimed" } };

		await run(seeds("First"));
		await edit(
			payload,
			"untimed",
			(await findOne(payload, "untimed", where)).id,
			{
				note: "By a person",
			},
		);
		await run(seeds("Second"));

		expect((await findOne(payload, "untimed", where))["note"]).toBe("Second");

		const before = await storedState(payload, { collections: ["untimed"] });
		const { writes } = await run(seeds("Second"));

		expect(writes("untimed")).toMatchObject({ unchanged: 1 });
		expect(await storedState(payload, { collections: ["untimed"] })).toEqual(
			before,
		);
	});
});
