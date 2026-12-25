import { sqliteAdapter } from "@payloadcms/db-sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bootPayload, findOne, recorder } from "./helpers/payload.js";
import { defineDummySeed } from "../../src/define-seed.js";
import { call, doc, global } from "../../src/entries.js";
import { localized } from "../../src/localized.js";
import { polyRef, ref } from "../../src/ref.js";
import { runDummySeeds } from "../../src/run.js";
import { content } from "../builders/seeds.js";

import type { DummySeed } from "../../src/types.js";
import type { GlobalConfig, Payload } from "payload";

/** Globals no other test saves, for what holds only before the first write. */
const unsaved = ["drafted-only", "never-saved"].map((slug): GlobalConfig => ({
	slug,
	versions: { drafts: true },
	fields: [{ name: "title", type: "text" }],
}));

let payload: Payload;

beforeAll(async () => {
	({ payload } = await bootPayload({ key: "globals", globals: unsaved }));
});

afterAll(async () => {
	await payload.destroy();
});

describe("globals", () => {
	it("writes a global and publishes it where it has drafts", async () => {
		await runDummySeeds({
			payload,
			seeds: [
				defineDummySeed({
					id: "settings",
					entries: () => [
						global("site-settings", {
							title: "Example",
							tagline: "A site",
						}),
					],
				}),
			],
		});

		const found = (await payload.findGlobal({
			slug: "site-settings",
			overrideAccess: true,
		})) as Record<string, unknown>;

		expect(found["title"]).toBe("Example");
		expect(found["_status"]).toBe("published");
	});

	/*
	 * Payload 4 stores `_status` per locale here, and only fills every locale
	 * when it creates the global. A draft left on an existing global is the case
	 * where each locale has to be published by its own write.
	 */
	it("publishes every locale of a global over a person's draft with force", async () => {
		await payload.updateGlobal({
			slug: "site-settings",
			locale: "de",
			data: { title: "Entwurf" },
			draft: true,
			overrideAccess: true,
		});

		await runDummySeeds({
			payload,
			seeds: [
				defineDummySeed({
					id: "settings",
					entries: () => [
						global(
							"site-settings",
							localized((t) => ({
								title: t({ en: "Example", de: "Beispiel" }),
							})),
						),
					],
				}),
			],
			force: true,
		});

		const statusIn = async (locale: "de" | "en"): Promise<unknown> => {
			const found = (await payload.findGlobal({
				slug: "site-settings",
				locale,
				overrideAccess: true,
			})) as Record<string, unknown>;

			return found["_status"];
		};

		expect(await statusIn("en")).toBe("published");
		expect(await statusIn("de")).toBe("published");
	});

	it("writes a global without versions live, and adds no status", async () => {
		await runDummySeeds({
			payload,
			seeds: [
				defineDummySeed({
					id: "banner",
					entries: () => [global("banner", { message: "Hello" })],
				}),
			],
		});

		const found = (await payload.findGlobal({
			slug: "banner",
			overrideAccess: true,
		})) as Record<string, unknown>;

		expect(found["message"]).toBe("Hello");
		expect(found["_status"]).toBeUndefined();
	});

	it("is idempotent", async () => {
		const seeds = [
			defineDummySeed({
				id: "banner",
				entries: () => [global("banner", { message: "Steady" })],
			}),
		];

		await runDummySeeds({ payload, seeds });

		const result = await runDummySeeds({ payload, seeds });
		const found = (await payload.findGlobal({
			slug: "banner",
			overrideAccess: true,
		})) as Record<string, unknown>;

		expect(found["message"]).toBe("Steady");
		expect(result.writes.get("banner")).toMatchObject({ unchanged: 1 });
	});

	it("resolves a ref inside a global", async () => {
		await runDummySeeds({
			payload,
			seeds: [
				defineDummySeed({
					id: "pages",
					entries: () => [doc("pages", { slug: "/", title: "Home" })],
				}),
				defineDummySeed({
					id: "settings",
					entries: () => [
						global("site-settings", {
							title: "Example",
							homepage: ref("pages", "/"),
						}),
					],
				}),
			],
		});

		const home = await payload.find({
			collection: "pages",
			where: { slug: { equals: "/" } },
			depth: 0,
			overrideAccess: true,
		});
		const found = (await payload.findGlobal({
			slug: "site-settings",
			depth: 0,
			overrideAccess: true,
		})) as Record<string, unknown>;

		expect(found["homepage"]).toBe(home.docs[0]?.id);
	});
});

describe("ownership of a global", () => {
	const settings = (tagline: string): readonly DummySeed[] =>
		content(() => [global("site-settings", { title: "Owned", tagline })]);
	const read = async (
		args: { draft?: boolean; locale?: "de" | "en" } = {},
	): Promise<Record<string, unknown>> =>
		await payload.findGlobal({
			slug: "site-settings",
			depth: 0,
			overrideAccess: true,
			...args,
		});
	/* Every test starts from settings the seed owns, whatever ran before it. */
	const owned = async (): Promise<void> => {
		await runDummySeeds({ payload, seeds: settings("First"), force: true });
	};

	const keptAsEdited = expect.objectContaining({
		kind: "global",
		key: "site-settings",
		action: "skipped",
		reason: "edited",
	}) as unknown;

	it("adds no version on an identical run", async () => {
		const versions = async (): Promise<number> =>
			(
				await payload.findGlobalVersions({
					slug: "site-settings",
					overrideAccess: true,
				})
			).totalDocs;

		await owned();

		const before = { stored: await read(), versions: await versions() };
		const result = await runDummySeeds({ payload, seeds: settings("First") });

		expect({ stored: await read(), versions: await versions() }).toEqual(
			before,
		);
		expect(result.writes.get("site-settings")).toMatchObject({
			updated: 0,
			unchanged: 1,
		});
	});

	it("follows a changed seed while nobody edited it", async () => {
		await owned();
		await runDummySeeds({ payload, seeds: settings("Second") });

		expect((await read())["tagline"]).toBe("Second");
	});

	it("keeps and reports one a person edited", async () => {
		const { reporter, events } = recorder();

		await owned();
		await payload.updateGlobal({
			slug: "site-settings",
			data: { title: "By a person" },
			overrideAccess: true,
		});
		await runDummySeeds({ payload, seeds: settings("Second"), reporter });

		expect(await read()).toMatchObject({
			title: "By a person",
			tagline: "First",
		});
		expect(events).toEqual([keptAsEdited]);
	});

	it("keeps and reports one with a draft in another locale only", async () => {
		const { reporter, events } = recorder();

		await owned();
		await payload.updateGlobal({
			slug: "site-settings",
			locale: "de",
			data: { title: "Entwurf" },
			draft: true,
			overrideAccess: true,
		});
		await runDummySeeds({ payload, seeds: settings("Second"), reporter });

		expect((await read({ draft: true, locale: "de" }))["title"]).toBe(
			"Entwurf",
		);
		expect((await read())["tagline"]).toBe("First");
		expect(events).toEqual([keptAsEdited]);
	});

	it("keeps and reports one a person has only saved as a draft", async () => {
		const { reporter, events } = recorder();

		await payload.updateGlobal({
			slug: "drafted-only",
			data: { title: "Drafted" },
			draft: true,
			overrideAccess: true,
		});
		await runDummySeeds({
			payload,
			seeds: content(() => [global("drafted-only", { title: "Seeded" })]),
			reporter,
		});

		expect(
			await payload.findGlobal({
				slug: "drafted-only",
				draft: true,
				overrideAccess: true,
			}),
		).toMatchObject({ title: "Drafted" });
		expect(events).toEqual([
			expect.objectContaining({ action: "skipped", reason: "unowned" }),
		]);
	});

	it("counts the first write as created", async () => {
		const result = await runDummySeeds({
			payload,
			seeds: content(() => [global("never-saved", { title: "First" })]),
		});

		expect(result.writes.get("never-saved")).toMatchObject({
			created: 1,
			updated: 0,
		});
	});
});

/*
 * The adapter leaves `updatedAt` as it was when a global's row has no other
 * column, so only the content tells whether somebody saved it.
 */
describe("ownership of a global that has only an array", () => {
	const rows = (label: string) => [{ collectionName: label }];
	const routes = (label: string): readonly DummySeed[] =>
		content(() => [global("routes", { entries: rows(label) })]);
	const save = async (label: string): Promise<void> => {
		await payload.updateGlobal({
			slug: "routes",
			data: { entries: rows(label) },
			overrideAccess: true,
		});
	};

	const labels = async (): Promise<unknown> =>
		(
			(await payload.findGlobal({ slug: "routes", overrideAccess: true }))[
				"entries"
			] as { collectionName: string }[]
		).map((it) => it.collectionName);

	it("follows a changed seed while nobody edited it", async () => {
		await runDummySeeds({ payload, seeds: routes("First"), force: true });

		const { writes } = await runDummySeeds({
			payload,
			seeds: routes("Second"),
		});

		expect(await labels()).toEqual(["Second"]);
		expect(writes.get("routes")).toMatchObject({ updated: 1 });
	});

	it("keeps and reports one a person edited", async () => {
		const { reporter, events } = recorder();

		await runDummySeeds({ payload, seeds: routes("First"), force: true });
		await save("By a person");
		await runDummySeeds({ payload, seeds: routes("Second"), reporter });

		expect(await labels()).toEqual(["By a person"]);
		expect(events).toEqual([
			expect.objectContaining({ action: "skipped", reason: "edited" }),
		]);
	});

	it("is kept when its record cannot tell whether somebody edited it", async () => {
		const { reporter, events } = recorder();

		await runDummySeeds({ payload, seeds: routes("First"), force: true });

		/* As a run leaves it while the config still has a plain field. */
		for (const name of await payload.kv.keys()) {
			// eslint-disable-next-line no-await-in-loop -- one entry per record
			const record = await payload.kv.get<Record<string, unknown>>(name);

			if (record?.["slug"] === "routes") {
				delete record["content"];
				// eslint-disable-next-line no-await-in-loop -- as above
				await payload.kv.set(name, record);
			}
		}

		await save("By a person");
		await runDummySeeds({ payload, seeds: routes("Second"), reporter });

		expect(await labels()).toEqual(["By a person"]);
		expect(events).toEqual([expect.objectContaining({ reason: "edited" })]);
	});

	it("stays the seed's when the run itself saves it afterwards", async () => {
		const later = content(
			() => [
				call("save", async () => {
					await save("By the run");
				}),
			],
			"later",
		);

		await runDummySeeds({ payload, seeds: routes("First"), force: true });
		await runDummySeeds({ payload, seeds: [...routes("First"), ...later] });
		await runDummySeeds({ payload, seeds: routes("Second") });

		expect(await labels()).toEqual(["Second"]);
	});

	it("stays the seed's when the config gains fields nobody filled in", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "payloadcms-dummy-db-"));
		const links = { name: "links", type: "array" } as const;
		const label = { name: "label", type: "text" } as const;
		const seedNavigation = async (
			name: string,
			fields: GlobalConfig["fields"],
		): Promise<unknown> => {
			const { payload: booted } = await bootPayload({
				key: `globals-${name}`,
				db: sqliteAdapter({
					client: { url: `file:${path.join(directory, "test.db")}` },
				}),
				globals: [{ slug: "navigation", fields }],
			});
			const { writes } = await runDummySeeds({
				payload: booted,
				seeds: content(() => [
					global("navigation", { links: [{ label: name }] }),
				]),
			});

			await booted.destroy();

			return writes.get("navigation");
		};

		await seedNavigation("before", [{ ...links, fields: [label] }]);

		expect(
			await seedNavigation("after", [
				{ ...links, fields: [label, { name: "note", type: "text" }] },
				{ name: "legal", type: "array", fields: [label] },
			]),
		).toMatchObject({ updated: 1, skipped: 0 });

		rmSync(directory, { recursive: true, force: true });
	});
});

describe("a fresh run", () => {
	it("points what was not reset at the documents it recreated", async () => {
		const seeds = content(() => [
			/* Moves the ids along, so the recreated page cannot reuse its own. */
			call("raw write", async ({ payload }) => {
				await payload.create({
					collection: "pages",
					data: {
						slug: `/filler-${String(Date.now())}`,
						title: "Filler",
						_status: "published",
					},
					overrideAccess: true,
				});
			}),
			doc("pages", { slug: "/fresh", title: "Home" }),
			doc("posts", {
				title: "Not reset",
				related: [polyRef("pages", "/fresh")],
			}),
			global("site-settings", {
				title: "Not reset",
				homepage: ref("pages", "/fresh"),
			}),
		]);

		await runDummySeeds({ payload, seeds, force: true });
		await runDummySeeds({
			payload,
			seeds,
			fresh: true,
			resetCollections: ["pages"],
		});

		const page = await findOne(payload, "pages", {
			slug: { equals: "/fresh" },
		});

		expect(
			await payload.findGlobal({
				slug: "site-settings",
				depth: 0,
				overrideAccess: true,
			}),
		).toMatchObject({ homepage: page.id });
		expect(
			await findOne(payload, "posts", { title: { equals: "Not reset" } }),
		).toMatchObject({ related: [{ relationTo: "pages", value: page.id }] });
	});
});
