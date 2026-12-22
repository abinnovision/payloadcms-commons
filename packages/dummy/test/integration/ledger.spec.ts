import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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

import type { DummyRecord, DummySeed } from "../../src/types.js";
import type { CollectionConfig, Payload } from "payload";

/** Two optional fields next to the key, for two calls that each set one. */
const profiles: CollectionConfig = {
	slug: "profiles",
	fields: [
		{ name: "name", type: "text", required: true, unique: true, index: true },
		{ name: "book", type: "relationship", relationTo: "books" },
		{ name: "bio", type: "text" },
	],
};

/** Its hook saves another seeded document, as a counter or a cache would. */
const visits: CollectionConfig = {
	slug: "visits",
	fields: [
		{ name: "name", type: "text", required: true, unique: true, index: true },
	],
	hooks: {
		afterChange: [
			async ({ doc, req }) => {
				await req.payload.update({
					collection: "profiles",
					where: { name: { equals: "Hooked" } },
					data: { bio: "Saved by a hook" },
					overrideAccess: true,
					req,
				});

				return doc as Record<string, unknown>;
			},
		],
	},
};

let payload: Payload;

beforeAll(async () => {
	({ payload } = await bootPayload({
		key: "ledger",
		collections: [profiles, visits],
	}));
});

afterAll(async () => {
	cleanScratch();
	rmSync(MEDIA_DIR, { recursive: true, force: true });
	await payload.destroy();
});

const recordsOf = async (slug: string): Promise<DummyRecord[]> => {
	const keys = (await payload.kv.keys()).filter((it) =>
		it.startsWith(`payloadcms-dummy:${slug}:`),
	);
	const records = await Promise.all(
		keys.map((key) => payload.kv.get<DummyRecord>(key)),
	);

	return records.flatMap((it) => it ?? []);
};

const recordOf = async (
	slug: string,
	key: string,
): Promise<DummyRecord | undefined> =>
	(await recordsOf(slug)).find((it) => it.key === key);

const profile = (name: string) =>
	findOne(payload, "profiles", { name: { equals: name } });

const boom = defineDummySeed({
	id: "boom",
	run: () => Promise.reject(new Error("interrupted")),
});

const interrupted = async (seeds: readonly DummySeed[]): Promise<void> => {
	await expect(
		runDummySeeds({ payload, seeds: [...seeds, boom] }),
	).rejects.toThrow("interrupted");
};

describe("the record of a document", () => {
	it("is finished and names the document's current save", async () => {
		await runDummySeeds({
			payload,
			seeds: content(async (ctx) => {
				await ctx.doc("books", {
					title: "Recorded",
					author: ctx.ref("authors", "Recorder"),
				});
				await ctx.doc("authors", { name: "Recorder" });
				await ctx.doc(
					"pages",
					{ slug: "/recorded", title: "Recorded" },
					{ locales: { de: { title: "Notiert" } } },
				);
				await ctx.global(
					"site-settings",
					{ title: "Recorded" },
					{ locales: { de: { title: "Notiert" } } },
				);
			}),
		});

		const book = await findOne(payload, "books", {
			title: { equals: "Recorded" },
		});
		const page = await findOne(payload, "pages", {
			slug: { equals: "/recorded" },
		});
		const settings = await payload.findGlobal({
			slug: "site-settings",
			overrideAccess: true,
		});

		expect(await recordOf("books", "Recorded")).toEqual({
			slug: "books",
			key: "Recorded",
			id: book.id,
			createdAt: book["createdAt"],
			savedAt: book["updatedAt"],
			input: expect.any(String),
		});
		expect(await recordOf("pages", "/recorded")).toEqual({
			slug: "pages",
			key: "/recorded",
			id: page.id,
			createdAt: page["createdAt"],
			savedAt: page["updatedAt"],
			input: expect.any(String),
		});
		expect(await recordOf("site-settings", "site-settings")).toEqual({
			slug: "site-settings",
			key: "site-settings",
			createdAt: settings["createdAt"],
			savedAt: settings["updatedAt"],
			input: expect.any(String),
		});
	});

	it("takes in what a later unit's hook saved, also when a unit threw", async () => {
		await interrupted([
			defineDummySeed({
				id: "profiles",
				run: async (ctx) => {
					await ctx.doc("profiles", { name: "Hooked" });
				},
			}),
			defineDummySeed({
				id: "visits",
				run: async (ctx) => {
					await ctx.doc("visits", { name: "First" });
				},
			}),
		]);

		const hooked = await profile("Hooked");
		const record = await recordOf("profiles", "Hooked");

		expect(hooked["bio"]).toBe("Saved by a hook");
		expect(record?.savedAt).toBe(hooked["updatedAt"]);
		expect(record?.pending).toBeUndefined();
	});

	it("does not exist for a document the seed did not write", async () => {
		await payload.create({
			collection: "profiles",
			data: { name: "By hand" },
			overrideAccess: true,
		});
		await runDummySeeds({
			payload,
			seeds: content(async (ctx) => {
				await ctx.doc("profiles", { name: "By hand" }, { keepIfExists: true });
			}),
		});

		expect(await recordOf("profiles", "By hand")).toBeUndefined();
	});

	it("is forgotten once its document is gone and no seed declares it", async () => {
		await runDummySeeds({
			payload,
			seeds: content(async (ctx) => {
				await ctx.doc("snippets", { key: "gone", body: "Seeded" });
			}),
		});
		await payload.delete({
			collection: "snippets",
			where: { key: { equals: "gone" } },
			overrideAccess: true,
		});
		await runDummySeeds({ payload, seeds: content(() => Promise.resolve()) });

		expect(await recordOf("snippets", "gone")).toBeUndefined();
	});

	it("is forgotten when a fresh run empties the collection", async () => {
		const seeds = [
			...content(async (ctx) => {
				await ctx.doc("snippets", { key: "emptied", body: "Seeded" });
			}, "snippets"),
			...content(async (ctx) => {
				await ctx.doc("tags", { name: "Other seed" });
			}, "tags"),
		];

		await runDummySeeds({ payload, seeds });
		await runDummySeeds({
			payload,
			seeds,
			only: ["tags"],
			fresh: true,
			resetCollections: ["snippets"],
		});

		expect(await recordsOf("snippets")).toEqual([]);
	});

	it("is left alone while the config does not have its collection", async () => {
		const record: DummyRecord = {
			slug: "elsewhere",
			key: "Other branch",
			id: 1,
			input: "0",
		};

		await payload.kv.set("payloadcms-dummy:elsewhere:0", record);
		await runDummySeeds({
			payload,
			seeds: content(async (ctx) => {
				await ctx.doc("tags", { name: "This branch" });
			}),
		});

		expect(await recordsOf("elsewhere")).toEqual([record]);
	});

	it("leaves entries of other users of the store alone", async () => {
		await payload.kv.set("app:cache", { value: 1 });
		await runDummySeeds({
			payload,
			seeds: content(async (ctx) => {
				await ctx.doc("tags", { name: "Neighbour" });
			}),
			fresh: true,
			prune: true,
			resetCollections: ["tags"],
		});

		expect(await payload.kv.get("app:cache")).toEqual({ value: 1 });
	});
});

describe("a call an earlier run left unfinished", () => {
	const book = (title: string): DummySeed =>
		defineDummySeed({
			id: "books",
			run: async (ctx) => {
				await ctx.doc("books", { title });
			},
		});
	const kept = (name: string, title: string): DummySeed =>
		defineDummySeed({
			id: "profiles",
			run: async (ctx) => {
				await ctx.doc(
					"profiles",
					{ name, book: ctx.ref("books", title) },
					{ keepIfExists: true },
				);
			},
		});

	it.each([
		{ when: "is missing", name: "Before target", interruptAfterTarget: false },
		{ when: "was written", name: "After target", interruptAfterTarget: true },
	])(
		"gets the ref of a keepIfExists document whose target $when",
		async ({ name, interruptAfterTarget }) => {
			const title = `${name} book`;
			const seeds = [kept(name, title), book(title)];

			await interrupted(interruptAfterTarget ? seeds : seeds.slice(0, 1));

			expect((await profile(name))["book"]).toBeNull();

			await runDummySeeds({ payload, seeds });

			const target = await findOne(payload, "books", {
				title: { equals: title },
			});

			expect((await profile(name))["book"]).toBe(target.id);
			expect((await recordOf("profiles", name))?.pending).toBeUndefined();
		},
	);

	it("is not completed over a person's edit", async () => {
		const seeds = [kept("Edited", "Edited book"), book("Edited book")];
		const { reporter, events } = recorder();

		await interrupted(seeds);
		await edit(payload, "profiles", (await profile("Edited")).id, {
			bio: "Written by a person",
		});
		await runDummySeeds({ payload, seeds, reporter });

		expect(await profile("Edited")).toMatchObject({
			book: null,
			bio: "Written by a person",
		});
		expect(events).toContainEqual(
			expect.objectContaining({ key: "Edited", reason: "edited" }),
		);
	});

	it("does not make a finished placeholder write again", async () => {
		const seeds = [
			defineDummySeed({
				id: "placeholder",
				run: async (ctx) => {
					await ctx.doc(
						"profiles",
						{ name: "Placeholder", bio: "To be written" },
						{ keepIfExists: true },
					);
				},
			}),
			defineDummySeed({
				id: "full",
				run: async (ctx) => {
					await ctx.doc("profiles", {
						name: "Placeholder",
						bio: "In full",
						book: ctx.ref("books", "Placeholder book"),
					});
				},
			}),
			book("Placeholder book"),
		];

		await interrupted(seeds.slice(0, 2));

		const result = await runDummySeeds({ payload, seeds });

		expect(result.writes.get("profiles")).toMatchObject({ skipped: 1 });
		expect((await profile("Placeholder"))["bio"]).toBe("In full");

		const rerun = await runDummySeeds({ payload, seeds });

		expect(rerun.writes.get("profiles")).toMatchObject({
			updated: 0,
			unchanged: 1,
			skipped: 1,
		});
	});

	it("leaves nothing pending once a mistyped ref is corrected", async () => {
		const seeds = (title: string) =>
			content(async (ctx) => {
				await ctx.doc("books", { title: "Spelled right" });
				await ctx.doc("profiles", {
					name: "Corrected",
					book: ctx.ref("books", title),
				});
			});

		await expect(
			runDummySeeds({ payload, seeds: seeds("Speled right") }),
		).rejects.toThrow(/never resolved/);

		expect((await recordOf("profiles", "Corrected"))?.pending).toHaveLength(1);

		await runDummySeeds({ payload, seeds: seeds("Spelled right") });

		expect((await recordOf("profiles", "Corrected"))?.pending).toBeUndefined();
	});

	it("is remembered while only leaves out the seed that may declare it", async () => {
		const seeds = [
			kept("Partly run", "Partly run book"),
			defineDummySeed({
				id: "bio",
				run: async (ctx) => {
					await ctx.doc("profiles", { name: "Partly run", bio: "Filled in" });
				},
			}),
			book("Partly run book"),
		];

		await interrupted(seeds.slice(0, 1));
		await runDummySeeds({ payload, seeds, only: ["bio"] });
		await runDummySeeds({ payload, seeds });

		expect(await profile("Partly run")).toMatchObject({
			book: expect.any(Number),
			bio: "Filled in",
		});
	});
});

describe("two calls that set different fields, the first with a forward ref", () => {
	const seeds = (name: string, keepIfExists: boolean): DummySeed[] => [
		defineDummySeed({
			id: "book",
			run: async (ctx) => {
				await ctx.doc(
					"profiles",
					{ name, book: ctx.ref("books", `${name} book`) },
					{ keepIfExists },
				);
			},
		}),
		defineDummySeed({
			id: "bio",
			run: async (ctx) => {
				await ctx.doc("profiles", { name, bio: "Written second" });
			},
		}),
		defineDummySeed({
			id: "books",
			run: async (ctx) => {
				await ctx.doc("books", { title: `${name} book` });
			},
		}),
	];

	describe.each([
		{ option: "without a keep option", keepIfExists: false },
		{ option: "with keepIfExists", keepIfExists: true },
	])("on a document $option", ({ keepIfExists }) => {
		it("leave both fields set after one run", async () => {
			const name = `Once ${String(keepIfExists)}`;

			await runDummySeeds({ payload, seeds: seeds(name, keepIfExists) });

			expect(await profile(name)).toMatchObject({
				book: expect.any(Number),
				bio: "Written second",
			});
		});

		it("leave both fields set after the run that follows an interruption", async () => {
			const name = `Interrupted ${String(keepIfExists)}`;

			await interrupted(seeds(name, keepIfExists));

			expect((await profile(name))["book"]).toBeNull();

			await runDummySeeds({ payload, seeds: seeds(name, keepIfExists) });

			expect(await profile(name)).toMatchObject({
				book: expect.any(Number),
				bio: "Written second",
			});
		});
	});

	const globalSeeds = (slug: string): DummySeed[] => [
		defineDummySeed({
			id: "homepage",
			run: async (ctx) => {
				await ctx.global("site-settings", {
					title: slug,
					homepage: ctx.ref("pages", slug),
				});
			},
		}),
		defineDummySeed({
			id: "tagline",
			run: async (ctx) => {
				await ctx.global("site-settings", {
					title: slug,
					tagline: `Second for ${slug}`,
				});
			},
		}),
		defineDummySeed({
			id: "pages",
			run: async (ctx) => {
				await ctx.doc("pages", { slug, title: "Home" });
			},
		}),
	];

	it.each([
		{ when: "one run", slug: "/global-once", before: [] },
		{
			when: "an interruption",
			slug: "/global-interrupted",
			before: [globalSeeds("/global-interrupted")],
		},
	])("leave both fields of a global set after $when", async (args) => {
		const { slug, before } = args;

		await Promise.all(before.map(interrupted));
		await runDummySeeds({ payload, seeds: globalSeeds(slug) });

		const page = await findOne(payload, "pages", { slug: { equals: slug } });

		expect(
			await payload.findGlobal({
				slug: "site-settings",
				depth: 0,
				overrideAccess: true,
			}),
		).toMatchObject({ homepage: page.id, tagline: `Second for ${slug}` });
	});
});

describe("finding a document again after its key was changed", () => {
	const linked = (heading: string) => [
		defineDummySeed({
			id: "posts",
			run: async (ctx) => {
				await ctx.doc("posts", {
					title: heading,
					related: [ctx.polyRef("pages", "/before")],
				});
			},
		}),
	];

	it("updates no duplicate into being, and refs to the seed's key resolve", async () => {
		const seeds = (title: string) =>
			content(async (ctx) => {
				await ctx.doc("pages", { slug: "/before", title });
			}, "pages");

		await runDummySeeds({ payload, seeds: seeds("First") });

		const page = await findOne(payload, "pages", {
			slug: { equals: "/before" },
		});

		await edit(payload, "pages", page.id, { slug: "/after" });
		await runDummySeeds({
			payload,
			seeds: [...seeds("Second"), ...linked("Linked in the same run")],
		});
		await runDummySeeds({
			payload,
			seeds: [...seeds("Second"), ...linked("Linked by itself")],
			only: ["posts"],
		});

		expect(
			await findAll(payload, "pages", { slug: { in: ["/before", "/after"] } }),
		).toEqual([
			expect.objectContaining({ id: page.id, slug: "/after", title: "First" }),
		]);

		for (const title of ["Linked in the same run", "Linked by itself"]) {
			expect(
				// eslint-disable-next-line no-await-in-loop -- two reads
				await findOne(payload, "posts", { title: { equals: title } }),
			).toMatchObject({ related: [{ relationTo: "pages", value: page.id }] });
		}
	});

	it("prefers the seed's upload to one a person made under its old name", async () => {
		const file = writePixelFile("reused.png");
		const seeds = content(async (ctx) => {
			await ctx.upload("media", file, { alt: "Name reused" });
			await ctx.doc("posts", {
				title: "Shows the seeded upload",
				hero: ctx.ref("media", "reused.png"),
			});
		});
		const { reporter, events } = recorder();

		await runDummySeeds({ payload, seeds });

		const { id } = await findOne(payload, "media", {
			alt: { equals: "Name reused" },
		});

		await payload.update({
			collection: "media",
			id,
			data: {},
			filePath: writePixelFile("renamed.png"),
			overrideAccess: true,
		});

		const theirs = await payload.create({
			collection: "media",
			data: { alt: "By a person" },
			filePath: writePixelFile("reused.png"),
			overrideAccess: true,
		});

		expect(theirs["filename"]).toBe("reused.png");

		await runDummySeeds({ payload, seeds, reporter });

		expect(events).toEqual([
			expect.objectContaining({ key: "reused.png", action: "unchanged" }),
			expect.objectContaining({ slug: "posts", action: "unchanged" }),
		]);
		expect(
			await findOne(payload, "posts", {
				title: { equals: "Shows the seeded upload" },
			}),
		).toMatchObject({ hero: id });
	});

	it("keeps one record per document when the naturalKeys entry changes", async () => {
		const run = (key: "code" | "label", note: string) =>
			runDummySeeds({
				payload,
				seeds: content(async (ctx) => {
					await ctx.doc("ambiguous", { code: "x", label: "y", note });
					/* The second document's values are the first one's, traded. */
					await ctx.doc("ambiguous", { code: "y", label: "x", note });
				}),
				naturalKeys: { ambiguous: key },
			});

		await run("code", "First");

		const before = await findAll(payload, "ambiguous");
		const result = await run("label", "Second");
		const records = await recordsOf("ambiguous");

		/* Written rather than kept as unowned, so both records moved along. */
		expect(result.writes.get("ambiguous")).toMatchObject({
			created: 0,
			updated: 2,
		});
		expect(records).toHaveLength(2);
		expect(new Map(records.map((it) => [it.key, it.id]))).toEqual(
			new Map(before.map((it) => [it["label"], it.id])),
		);
	});
});

describe("a database without the payload-kv table", () => {
	it("fails before the first write and names the migration", async () => {
		const { payload: bare } = await bootPayload({ key: "ledger-without-kv" });

		await bare.create({
			collection: "tags",
			data: { name: "By hand" },
			overrideAccess: true,
		});
		await bare.db.execute({
			drizzle: bare.db.drizzle as never,
			raw: "DROP TABLE payload_kv",
		});

		await expect(
			runDummySeeds({
				payload: bare,
				seeds: content(async (ctx) => {
					await ctx.doc("tags", { name: "Never written" });
				}),
				fresh: true,
				resetCollections: ["tags"],
			}),
		).rejects.toThrow(/payload-kv table.*create and run the app's migrations/s);
		expect((await findAll(bare, "tags")).map((it) => it["name"])).toEqual([
			"By hand",
		]);

		await bare.destroy();
	});
});
