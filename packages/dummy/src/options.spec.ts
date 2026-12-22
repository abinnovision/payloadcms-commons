import { describe, expect, it } from "vitest";

import { normalizeOptions } from "./options.js";
import { dummyRef } from "./ref.js";
import { buildFixtureConfig } from "../test/fixtures/config.js";

import type { DummyRunOptions, DummySeed } from "./types.js";
import type { Payload, SanitizedConfig } from "payload";

/*
 * Only `config` is read, so a structural stub stands in for the instance. A
 * unit spec never boots Payload.
 */
const stub = (config: SanitizedConfig): Payload =>
	({ config }) as unknown as Payload;

const normalize = async (
	over: Partial<DummyRunOptions> = {},
): Promise<ReturnType<typeof normalizeOptions>> =>
	normalizeOptions({
		payload: stub(await buildFixtureConfig()),
		seeds: [],
		...over,
	});

describe("normalizeOptions", () => {
	it("derives a natural key from the single unique field", async () => {
		const options = await normalize();

		expect(options.keyFor("pages")).toBe("slug");
		expect(options.keyFor("tags")).toBe("name");
		expect(options.keyFor("snippets")).toBe("key");
	});

	it("derives email on an auth collection, which Payload marks unique", async () => {
		expect((await normalize()).keyFor("users")).toBe("email");
	});

	it("identifies an upload without a unique field by its filename", async () => {
		expect((await normalize()).keyFor("media")).toBe("filename");
	});

	it("prefers an override to the derived key", async () => {
		const options = await normalize({ naturalKeys: { pages: "title" } });

		expect(options.keyFor("pages")).toBe("title");
	});

	it("refuses a collection with two unique fields, naming both", async () => {
		const options = await normalize();

		expect(() => options.keyFor("ambiguous")).toThrow(
			/more than one unique field \(code, label\)/,
		);
	});

	it("refuses a collection with no unique field", async () => {
		const options = await normalize();

		expect(() => options.keyFor("keyless")).toThrow(/has no unique field/);
	});

	it("refuses an empty list in naturalKeys, which would match any document", async () => {
		const options = await normalize({ naturalKeys: { pages: [] } });

		expect(() => options.keyFor("pages")).toThrow(
			/naturalKeys names no field for "pages"/,
		);
	});

	it("does not refuse at normalize time, only at first use", async () => {
		await expect(normalize()).resolves.toBeDefined();
	});

	it("names the collections that exist when given one that does not", async () => {
		const options = await normalize();

		expect(() => options.keyFor("nope")).toThrow(
			/no collection "nope".*Collections: users, pages/s,
		);
	});

	it("reads drafts off the config rather than being told", async () => {
		const options = await normalize();

		expect(options.collectionHasDrafts("pages")).toBe(true);
		expect(options.collectionHasDrafts("tags")).toBe(false);
		// Versions without drafts: a write goes live and leaves a version.
		expect(options.collectionHasDrafts("snippets")).toBe(false);
	});

	it("reads a global's drafts off the config too", async () => {
		const options = await normalize();

		expect(options.globalHasDrafts("site-settings")).toBe(true);
		expect(options.globalHasDrafts("banner")).toBe(false);
	});

	it("knows which collections take a file", async () => {
		const options = await normalize();

		expect(options.isUpload("media")).toBe(true);
		expect(options.isUpload("pages")).toBe(false);
	});

	it("matches an upload on every filename Payload may store it under", () => {
		const options = (fields: { name: string; type: string }[]) => {
			const config: unknown = {
				collections: [{ slug: "media", upload: true, fields }],
			};

			return normalizeOptions({
				payload: stub(config as SanitizedConfig),
				seeds: [],
			});
		};

		expect(options([]).uploadFilenames("media", "hero.png")).toEqual([
			"hero.png",
		]);
		expect(
			options([{ name: "original", type: "group" }]).keyWhere(
				"media",
				"filename",
				"hero.png",
			),
		).toEqual({ filename: { in: ["hero.png", "hero-original.png"] } });
		expect(options([]).keyWhere("media", "alt", "Hero")).toEqual({
			alt: { equals: "Hero" },
		});
	});

	it("queries every field of a combined key, a null one as missing", async () => {
		const key = ["title", "hero"] as const;
		const options = await normalize({ naturalKeys: { posts: key } });

		expect(options.keyFor("posts")).toEqual(key);
		expect(
			options.keyWhere("posts", key, { title: "Intro", hero: null }),
		).toEqual({
			and: [{ title: { equals: "Intro" } }, { hero: { exists: false } }],
		});
	});

	it("identifies a combined key by its parts in declared order, refs by key", async () => {
		const options = await normalize({
			naturalKeys: { posts: ["title", "hero"] },
		});
		const hero = dummyRef("media", "hero.png");

		expect(options.identify("posts", { hero, title: "Intro" })).toBe(
			'["Intro",["media","hero.png"]]',
		);
		expect(options.identify("pages", "/")).toBe("/");
	});

	it("refuses a key that does not carry exactly the declared fields", async () => {
		const options = await normalize({
			naturalKeys: { posts: ["title", "hero"] },
		});

		expect(() =>
			options.identify("posts", { title: "Intro", subtitle: "x" }),
		).toThrow(/made of title, hero\. Missing: hero\. Unknown: subtitle\./);
		expect(() =>
			options.identify("posts", { title: "Intro", hero: 1, subtitle: "x" }),
		).toThrow(/hero\. Unknown: subtitle\./);
		expect(() => options.identify("posts", "Intro")).toThrow(
			/Missing: title, hero\./,
		);
		expect(() => options.identify("pages", { slug: "/" })).toThrow(
			/the one field "slug"/,
		);
	});

	it("turns force on for a fresh run", async () => {
		expect((await normalize()).force).toBe(false);
		expect((await normalize({ force: true })).force).toBe(true);
		expect((await normalize({ fresh: true })).force).toBe(true);
	});

	it("refuses to prune while only leaves seeds out", async () => {
		await expect(normalize({ prune: true, only: ["pages"] })).rejects.toThrow(
			/prune cannot be combined with only/,
		);
		await expect(normalize({ prune: true, only: [] })).resolves.toMatchObject({
			prune: true,
		});
	});

	it("refuses a seed without exactly one of run and entries, naming it", async () => {
		const run = () => Promise.resolve();

		await expect(
			normalize({
				// @ts-expect-error -- the type admits one of the two
				seeds: [{ id: "both", run, entries: () => [] }],
			}),
		).rejects.toThrow(/Seed "both" has both run and entries/);
		await expect(
			normalize({
				// @ts-expect-error -- the type asks for one of the two
				seeds: [{ id: "none" }],
			}),
		).rejects.toThrow(/Seed "none" has neither run nor entries/);
	});

	it("refuses to plan a fresh run", async () => {
		await expect(normalize({ plan: true, fresh: true })).rejects.toThrow(
			/plan cannot be combined with fresh/,
		);
	});

	it("leaves seeds with run out of a plan, and out of a plan only", async () => {
		const seeds: DummySeed[] = [
			{ id: "written", run: () => Promise.resolve() },
			{ id: "declared", entries: () => [] },
		];
		const planned = await normalize({ seeds, plan: true });
		const run = await normalize({ seeds });

		expect(planned.seeds.map((it) => it.id)).toEqual(["declared"]);
		expect(planned).toMatchObject({ unplanned: ["written"], partial: true });
		expect(run.seeds.map((it) => it.id)).toEqual(["written", "declared"]);
		expect(run).toMatchObject({ unplanned: [], partial: false });
	});

	it("defaults fresh, the reset list and the reporter", async () => {
		const options = await normalize();

		expect(options.fresh).toBe(false);
		expect(options.resetCollections).toEqual([]);
		expect(options.reporter).toEqual({});
	});
});
