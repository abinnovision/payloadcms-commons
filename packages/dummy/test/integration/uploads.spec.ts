import { payloadMajor } from "@internal/test-utils/payload-major";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { defineDummySeed } from "../../src/define-seed.js";
import { doc, upload } from "../../src/entries.js";
import { ref } from "../../src/ref.js";
import { runDummySeeds } from "../../src/run.js";
import { MEDIA_DIR } from "../fixtures/collections.js";
import {
	bootPayload,
	cleanScratch,
	findAll,
	findOne,
	recorder,
	writePixelFile,
} from "./helpers/payload.js";

import type { CollectionConfig, Payload } from "payload";

/** An upload collection with drafts, which a seed publishes like any other. */
const drafted: CollectionConfig = {
	slug: "drafted-media",
	versions: { drafts: true },
	upload: { staticDir: MEDIA_DIR, mimeTypes: ["image/*"] },
	fields: [{ name: "alt", type: "text" }],
};

/** Remembers the seed's basename, for a name Payload or a hook may rewrite. */
const sourced: CollectionConfig = {
	slug: "sourced-media",
	upload: { staticDir: MEDIA_DIR, mimeTypes: ["image/*"] },
	fields: [
		{ name: "source", type: "text", index: true },
		{ name: "alt", type: "text" },
	],
};

/** Takes any file, also one whose bytes do not tell its type. */
const files: CollectionConfig = {
	slug: "files",
	upload: { staticDir: MEDIA_DIR },
	fields: [{ name: "note", type: "text" }],
};

let payload: Payload;

beforeAll(async () => {
	({ payload } = await bootPayload({
		key: "uploads",
		collections: [drafted, sourced, files],
	}));
});

afterAll(async () => {
	cleanScratch();
	rmSync(MEDIA_DIR, { recursive: true, force: true });
	await payload.destroy();
});

const uploadSeed = (filePath: string, alt: string) =>
	defineDummySeed({
		id: "media",
		entries: () => [upload("media", filePath, { alt })],
	});

describe("uploads", () => {
	it("stores the file, with its real size and type", async () => {
		const file = writePixelFile("hero.png");
		const warned = vi.fn();

		await runDummySeeds({
			payload,
			seeds: [uploadSeed(file, "Hero")],
			reporter: { warned },
		});

		const found = await payload.find({
			collection: "media",
			where: { filename: { contains: "hero" } },
			overrideAccess: true,
		});

		expect(found.docs[0]?.["mimeType"]).toBe("image/png");
		expect(found.docs[0]?.["filesize"]).toBeGreaterThan(0);
		expect(found.docs[0]?.["alt"]).toBe("Hero");
		expect(warned).not.toHaveBeenCalled();
	});

	it("reuses the same document on a re-run, deduped on the basename", async () => {
		await runDummySeeds({
			payload,
			seeds: [uploadSeed(writePixelFile("dedup.png"), "First")],
		});

		const result = await runDummySeeds({
			payload,
			seeds: [uploadSeed(writePixelFile("dedup.png"), "Second")],
		});
		const found = await payload.find({
			collection: "media",
			where: { filename: { contains: "dedup" } },
			overrideAccess: true,
		});

		expect(found.docs).toHaveLength(1);
		expect(result.writes.get("media")).toMatchObject({
			created: 0,
			updated: 1,
		});
	});

	it("updates the metadata and leaves the stored file alone", async () => {
		await runDummySeeds({
			payload,
			seeds: [uploadSeed(writePixelFile("meta.png"), "First")],
		});

		const before = await payload.find({
			collection: "media",
			where: { filename: { contains: "meta" } },
			overrideAccess: true,
		});

		await runDummySeeds({
			payload,
			seeds: [uploadSeed(writePixelFile("meta.png"), "Second")],
		});

		const after = await payload.find({
			collection: "media",
			where: { filename: { contains: "meta" } },
			overrideAccess: true,
		});

		expect(after.docs[0]?.["alt"]).toBe("Second");
		expect(after.docs[0]?.["filename"]).toBe(before.docs[0]?.["filename"]);
		expect(after.docs[0]?.["filesize"]).toBe(before.docs[0]?.["filesize"]);
	});

	it("publishes an upload in a draft-enabled collection", async () => {
		const seeds = [
			defineDummySeed({
				id: "drafted",
				entries: () => [
					upload("drafted-media", writePixelFile("drafted.png"), {
						alt: "Drafted",
					}),
				],
			}),
		];
		const status = async (): Promise<unknown> => {
			const found = await payload.find({
				collection: "drafted-media",
				overrideAccess: true,
			});

			return found.docs[0]?.["_status"];
		};

		await runDummySeeds({ payload, seeds });

		expect(await status()).toBe("published");

		await runDummySeeds({ payload, seeds });

		expect(await status()).toBe("published");
	});

	it("is addressable by its basename, so a ref resolves to it", async () => {
		await runDummySeeds({
			payload,
			seeds: [
				uploadSeed(writePixelFile("cover.png"), "Cover"),
				defineDummySeed({
					id: "posts",
					entries: () => [
						doc("posts", {
							title: "Illustrated",
							hero: ref("media", "cover.png"),
						}),
					],
				}),
			],
		});

		const cover = await payload.find({
			collection: "media",
			where: { filename: { contains: "cover" } },
			overrideAccess: true,
		});
		const post = await payload.find({
			collection: "posts",
			where: { title: { equals: "Illustrated" } },
			depth: 0,
			overrideAccess: true,
		});

		expect(post.docs[0]?.["hero"]).toBe(cover.docs[0]?.id);
	});

	it("resolves a ref to an upload an earlier run wrote", async () => {
		await runDummySeeds({
			payload,
			seeds: [uploadSeed(writePixelFile("banner.png"), "Banner")],
		});
		await runDummySeeds({
			payload,
			seeds: [
				defineDummySeed({
					id: "posts",
					entries: () => [
						doc("posts", {
							title: "Bannered",
							hero: ref("media", "banner.png"),
						}),
					],
				}),
			],
		});

		const banner = await payload.find({
			collection: "media",
			where: { filename: { contains: "banner" } },
			overrideAccess: true,
		});
		const post = await payload.find({
			collection: "posts",
			where: { title: { equals: "Bannered" } },
			depth: 0,
			overrideAccess: true,
		});

		expect(post.docs[0]?.["hero"]).toBe(banner.docs[0]?.id);
	});

	it("refuses a collection that takes no file", async () => {
		await expect(
			runDummySeeds({
				payload,
				seeds: [
					defineDummySeed({
						id: "bad",
						entries: () => [upload("pages", writePixelFile())],
					}),
				],
			}),
		).rejects.toThrow(/has no upload config.*Use doc\(\) instead/s);
	});
});

describe("an upload's file", () => {
	const media = (name: string) =>
		findOne(payload, "media", { filename: { contains: name } });
	const pathOf = (doc: Record<string, unknown>): string =>
		path.join(MEDIA_DIR, String(doc["filename"]));
	const bytesOf = (doc: Record<string, unknown>): Buffer =>
		readFileSync(pathOf(doc));
	const removeStored = async (name: string): Promise<void> => {
		rmSync(pathOf(await media(name)));
	};

	it("replaces the stored one of the same document when it changed", async () => {
		const changed = writePixelFile("changing.png", "second");

		await runDummySeeds({
			payload,
			seeds: [uploadSeed(writePixelFile("changing.png", "first"), "Same")],
		});

		const before = await media("changing");
		const result = await runDummySeeds({
			payload,
			seeds: [uploadSeed(changed, "Same")],
		});
		const after = await media("changing");

		expect(result.writes.get("media")).toMatchObject({ updated: 1 });
		expect(after.id).toBe(before.id);
		expect(bytesOf(after)).toEqual(readFileSync(changed));

		/* Found again under its basename, also where Payload renamed the file. */
		const relabelled = await runDummySeeds({
			payload,
			seeds: [uploadSeed(changed, "Other")],
		});

		expect(relabelled.writes.get("media")).toMatchObject({
			created: 0,
			updated: 1,
		});
		expect((await media("changing"))["alt"]).toBe("Other");
	});

	/* Payload 4 gives every replaced local file a free name. */
	it.runIf(payloadMajor() === 3)(
		"keeps its filename when replaced",
		async () => {
			const seeds = (trailer: string) => [
				uploadSeed(writePixelFile("named.png", trailer), "Named"),
			];

			await runDummySeeds({ payload, seeds: seeds("first") });

			const before = await media("named");

			await runDummySeeds({ payload, seeds: seeds("second") });

			expect((await media("named"))["filename"]).toBe(before["filename"]);
		},
	);

	it("is not sent again when only the metadata changed", async () => {
		const file = writePixelFile("relabelled.png");

		await runDummySeeds({ payload, seeds: [uploadSeed(file, "First")] });

		const onDisk = pathOf(await media("relabelled"));

		/* Only a file that is not written keeps bytes no seed ever had. */
		writeFileSync(onDisk, "marker");
		await runDummySeeds({ payload, seeds: [uploadSeed(file, "Second")] });

		expect((await media("relabelled"))["alt"]).toBe("Second");
		expect(readFileSync(onDisk, "utf8")).toBe("marker");
	});

	it("is kept and reported once a person replaced it", async () => {
		const { reporter, events } = recorder();
		const theirs = writePixelFile("theirs.png", "by a person");

		await runDummySeeds({
			payload,
			seeds: [uploadSeed(writePixelFile("ours.png"), "Ours")],
		});

		const { id } = await media("ours");

		await payload.update({
			collection: "media",
			id,
			data: {},
			filePath: theirs,
			overrideAccess: true,
		});
		await runDummySeeds({
			payload,
			seeds: [uploadSeed(writePixelFile("ours.png", "changed"), "Ours")],
			reporter,
		});

		const kept = await findOne(payload, "media", { id: { equals: id } });

		expect(bytesOf(kept)).toEqual(readFileSync(theirs));
		expect(events).toEqual([
			expect.objectContaining({ key: "ours.png", reason: "edited" }),
		]);
	});

	/* Payload 4 reads the stored file before it replaces it. */
	it.runIf(payloadMajor() === 3)("is restored by force", async () => {
		const file = writePixelFile("missing.png");
		const seeds = [uploadSeed(file, "Missing")];

		await runDummySeeds({ payload, seeds });
		await removeStored("missing");
		await runDummySeeds({ payload, seeds, force: true });

		expect(bytesOf(await media("missing"))).toEqual(readFileSync(file));
	});

	it.runIf(payloadMajor() === 4)(
		"is named when force cannot restore it",
		async () => {
			const seeds = [uploadSeed(writePixelFile("missing.png"), "Missing")];

			await runDummySeeds({ payload, seeds });
			await removeStored("missing");

			await expect(
				runDummySeeds({ payload, seeds, force: true }),
			).rejects.toThrow(/media "missing\.png": .*ENOENT/s);
		},
	);
});

describe("an upload named like the stored file of another one", () => {
	it("gets a document of its own, and keeps it", async () => {
		const cat = writePixelFile("cat.png");
		const other = writePixelFile("cat-1.png", "another cat");
		const seeds = (...files: string[]) =>
			files.map((file) =>
				defineDummySeed({
					id: path.basename(file),
					entries: () => [upload("media", file, { alt: path.basename(file) })],
				}),
			);
		const cats = () =>
			findAll(payload, "media", { alt: { in: ["cat.png", "cat-1.png"] } });

		/* A file that is in the way makes Payload pick the next free name. */
		writeFileSync(path.join(MEDIA_DIR, "cat.png"), "in the way");
		await runDummySeeds({ payload, seeds: seeds(cat) });

		const [first] = await cats();

		expect(first?.["filename"]).toBe("cat-1.png");

		const added = await runDummySeeds({ payload, seeds: seeds(cat, other) });

		expect(added.writes.get("media")).toMatchObject({
			created: 1,
			unchanged: 1,
		});

		const both = await cats();

		expect(both).toHaveLength(2);
		expect(both).toContainEqual(first);

		const again = await runDummySeeds({ payload, seeds: seeds(cat, other) });

		expect(again.writes.get("media")).toMatchObject({ unchanged: 2 });
		expect(await cats()).toEqual(both);
	});
});

describe("an upload identified by a field of its own", () => {
	const seeds = (alt: string) => [
		defineDummySeed({
			id: "sourced",
			entries: () => [
				upload("sourced-media", writePixelFile("sourced.png"), {
					alt,
				}),
			],
		}),
	];

	it("carries the basename again after a naturalKeys entry was added", async () => {
		await runDummySeeds({ payload, seeds: seeds("First") });
		await runDummySeeds({
			payload,
			seeds: seeds("Second"),
			naturalKeys: { "sourced-media": "source" },
		});

		expect(
			await findOne(payload, "sourced-media", {
				source: { equals: "sourced.png" },
			}),
		).toMatchObject({ alt: "Second" });
	});

	it("leaves a person's file of the same name alone when it changes", async () => {
		const seeds = (trailer: string) => [
			defineDummySeed({
				id: "taken",
				entries: () => [
					upload("sourced-media", writePixelFile("taken.png", trailer)),
				],
			}),
		];
		const naturalKeys = { "sourced-media": "source" };
		const theirs = await payload.create({
			collection: "sourced-media",
			data: { alt: "By a person" },
			filePath: writePixelFile("taken.png", "by a person"),
			overrideAccess: true,
		});
		const stored = path.join(MEDIA_DIR, String(theirs["filename"]));
		const before = readFileSync(stored);

		await runDummySeeds({ payload, seeds: seeds("first"), naturalKeys });
		await runDummySeeds({ payload, seeds: seeds("second"), naturalKeys });

		const ours = await findOne(payload, "sourced-media", {
			source: { equals: "taken.png" },
		});

		expect(readFileSync(stored)).toEqual(before);
		expect(
			readFileSync(path.join(MEDIA_DIR, String(ours["filename"]))),
		).toEqual(readFileSync(writePixelFile("taken.png", "second")));
	});

	it("refuses several fields, because the basename is one value", async () => {
		await expect(
			runDummySeeds({
				payload,
				seeds: [
					defineDummySeed({
						id: "sourced",
						entries: () => [
							upload("sourced-media", writePixelFile("several.png"), {
								alt: "Several",
							}),
						],
					}),
				],
				naturalKeys: { "sourced-media": ["source", "alt"] },
			}),
		).rejects.toThrow(/sourced-media: .*naturalKeys has to name one field/s);
		expect(
			await findAll(payload, "sourced-media", { alt: { equals: "Several" } }),
		).toEqual([]);
	});
});

describe("an upload from memory", () => {
	const mail = (name: string, text: string) => ({
		name,
		data: Buffer.from(text),
		mimetype: "message/rfc822",
	});
	const run = async (file: ReturnType<typeof mail> | string) =>
		await runDummySeeds({
			payload,
			seeds: [
				defineDummySeed({
					id: "files",
					entries: () => [
						doc("tags", { name: "Before the file" }),
						upload("files", file),
					],
				}),
			],
		});
	const bytes = (stored: Record<string, unknown>) =>
		readFileSync(path.join(MEDIA_DIR, String(stored["filename"])), "utf8");

	it("stores its bytes, type and size, and changes the same document", async () => {
		await run(mail("quote.eml", "Subject: One"));

		const [first] = await findAll(payload, "files");

		expect(first).toMatchObject({
			mimeType: "message/rfc822",
			filesize: 12,
			filename: expect.stringMatching(/^quote(-original)?\.eml$/) as unknown,
		});
		expect(bytes(first ?? {})).toBe("Subject: One");

		const same = await run(mail("quote.eml", "Subject: One"));

		expect(same.writes.get("files")).toMatchObject({ unchanged: 1 });

		await run(mail("quote.eml", "Subject: Two!"));

		const after = await findAll(payload, "files");

		expect(after).toHaveLength(1);
		expect(after[0]).toMatchObject({ id: first?.id, filesize: 13 });
		expect(bytes(after[0] ?? {})).toBe("Subject: Two!");
	});

	it("is the same upload as a path with its name and bytes", async () => {
		const file = writePixelFile("both.png");

		await run(file);

		const result = await run({
			name: "both.png",
			data: readFileSync(file),
			mimetype: "image/png",
		});

		expect(result.writes.get("files")).toMatchObject({ unchanged: 1 });
	});

	it.each(["mails/quote.eml", "mails\\quote.eml", ""])(
		"is refused before the first write when it is named %j",
		async (name) => {
			await payload.delete({
				collection: "tags",
				where: { name: { equals: "Before the file" } },
				overrideAccess: true,
			});

			await expect(run(mail(name, "Hi"))).rejects.toThrow(
				/files: the file name ".*" is empty or contains a path/,
			);
			expect(
				await findAll(payload, "tags", { name: { equals: "Before the file" } }),
			).toEqual([]);
		},
	);
});
