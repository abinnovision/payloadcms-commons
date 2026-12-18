import { payloadMajor } from "@internal/test-utils/payload-major";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient, uploadPut } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";
import { MEDIA_DIR } from "../fixtures/collections.js";

import type { McpClient } from "./helpers/mcp.js";
import type { Booted } from "./helpers/payload.js";
import type { CollectionConfig } from "payload";

const PHOTOS_DIR = join(
	tmpdir(),
	`mcpx-fixture-photos-v${String(payloadMajor())}`,
);

// Typed loosely because Payload 4 names image sizes differently.
const IMAGE_SIZES: object = {
	imageSizes: [{ name: "square", width: 100, height: 100 }],
};

// An upload collection with drafts and a size cropped around the focal point.
const photos: CollectionConfig = {
	slug: "photos",
	upload: {
		staticDir: PHOTOS_DIR,
		mimeTypes: ["image/*"],
		...IMAGE_SIZES,
	},
	versions: { drafts: true },
	fields: [{ name: "alt", type: "text" }],
};

// Image sizes without a focal point: Payload still adds focalX and focalY.
const banners: CollectionConfig = {
	slug: "banners",
	upload: {
		staticDir: PHOTOS_DIR,
		mimeTypes: ["image/*"],
		focalPoint: false,
		...IMAGE_SIZES,
	},
	fields: [{ name: "alt", type: "text" }],
};

const RED = { r: 255, g: 0, b: 0 };
const BLUE = { r: 0, g: 0, b: 255 };

// A 2400x1200 image, red on the left half and blue on the right.
const halves = (): Promise<Buffer> =>
	sharp({
		create: { width: 2400, height: 1200, channels: 3, background: RED },
	})
		.composite([
			{
				input: {
					create: { width: 1200, height: 1200, channels: 3, background: BLUE },
				},
				left: 1200,
				top: 0,
			},
		])
		.png()
		.toBuffer();

type Doc = Record<string, unknown> & {
	id: number | string;
	sizes: { square: { filename: string } };
};

// Payload 4 has no `sharp` option.
describe.skipIf(payloadMajor() === 4)("focal point through MCP", () => {
	let booted: Booted;
	let mcp: McpClient;

	beforeAll(async () => {
		booted = await bootPayload({
			key: "mcpx-focal-point",
			collections: [photos, banners],
			sharp,
			plugin: { collections: { photos: true, banners: true } },
		});

		mcp = createMcpClient(booted, (await seedConnection(booted.payload)).key);
	});

	afterAll(async () => {
		await booted.payload.destroy();
		await Promise.all(
			[PHOTOS_DIR, MEDIA_DIR].map((dir) =>
				rm(dir, { recursive: true, force: true }),
			),
		);
	});

	const readDoc = async (id: number | string, draft: boolean): Promise<Doc> =>
		(await booted.payload.findByID({
			collection: "photos" as never,
			id,
			depth: 0,
			draft,
			overrideAccess: true,
		})) as unknown as Doc;

	// A published photo, so a later write lands in a draft.
	const publishedPhoto = async (): Promise<Doc> => {
		const data = await halves();
		const created = (await booted.payload.create({
			collection: "photos" as never,
			data: { alt: "Halves", _status: "published" },
			file: {
				data,
				mimetype: "image/png",
				name: "halves.png",
				size: data.length,
			},
			overrideAccess: true,
		})) as unknown as Doc;

		return created;
	};

	// The mean colour of a stored size, read from disk.
	const colorOf = async (filename: string) => {
		const { channels } = await sharp(join(PHOTOS_DIR, filename)).stats();

		return { r: channels[0]?.mean ?? 0, b: channels[2]?.mean ?? 0 };
	};

	const patchFocal = (id: number | string, x: number, y = 50) =>
		mcp.call("patchDocument", {
			collection: "photos",
			id,
			locale: "en",
			patches: [
				{ op: "replace", path: "/focalX", value: x },
				{ op: "replace", path: "/focalY", value: y },
			],
		});

	it("describes focalX and focalY", async () => {
		const result = await mcp.call("describeSchema", { collection: "photos" });
		const [root] = result.data as unknown as {
			fields: { path: string; min?: number; max?: number }[];
		}[];

		expect(root?.fields).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ path: "/focalX", min: 0, max: 100 }),
				expect.objectContaining({ path: "/focalY", min: 0, max: 100 }),
			]),
		);
	});

	it("says in patchDocument that a focal point change applies live", async () => {
		const tool = (await mcp.list()).find(
			(candidate) => candidate.name === "patchDocument",
		);

		expect(tool?.description).toContain(
			"Focal point changes re-crop images live, even in drafts.",
		);
	});

	it("re-crops the sizes around a new focal point, live on a published photo", async () => {
		const { id, sizes } = await publishedPhoto();
		const square = sizes.square.filename;

		const right = await patchFocal(id, 100);

		expect(right.isError).toBe(false);
		expect(right.data["notApplied"]).toBeUndefined();
		expect(await readDoc(id, true)).toMatchObject({ focalX: 100, focalY: 50 });
		expect((await readDoc(id, false)).sizes.square.filename).toBe(square);

		const blue = await colorOf(square);

		expect(blue.b).toBeGreaterThan(200);
		expect(blue.r).toBeLessThan(50);

		// Payload ignores a 0 in the data, so this proves the edit path.
		const left = await patchFocal(id, 0);

		expect(left.isError).toBe(false);
		expect(await readDoc(id, true)).toMatchObject({ focalX: 0 });

		const red = await colorOf(square);

		expect(red.r).toBeGreaterThan(200);
		expect(red.b).toBeLessThan(50);
	});

	it("refuses a focal point outside 0 to 100 and writes nothing", async () => {
		const { id, updatedAt } = await publishedPhoto();
		const result = await patchFocal(id, 120);

		expect(result.isError).toBe(true);
		expect(JSON.stringify(result.data["problems"])).toContain("/focalX");
		expect((await readDoc(id, true))["updatedAt"]).toBe(updatedAt);
	});

	it("creates a photo around a focal point of 0", async () => {
		const body = await halves();
		const result = await mcp.call("createDocument", {
			collection: "photos",
			locale: "en",
			data: { alt: "Left", focalX: 0, focalY: 50 },
			file: { filename: "left.png", mimeType: "image/png", size: body.length },
		});
		const upload = result.data["upload"] as {
			url: string;
			headers: Record<string, string>;
		};
		const response = await uploadPut(booted, {
			url: upload.url,
			headers: { ...upload.headers, "content-length": String(body.length) },
			body,
		});
		const { id } = (await response.json()) as { id: number };
		const doc = await readDoc(id, true);

		expect(doc).toMatchObject({ focalX: 0, focalY: 50 });
		expect((await colorOf(doc.sizes.square.filename)).r).toBeGreaterThan(200);
	});

	it("refuses a focal point where the collection turns it off", async () => {
		const data = await halves();
		const { id } = (await booted.payload.create({
			collection: "banners" as never,
			data: { alt: "Banner" },
			file: {
				data,
				mimetype: "image/png",
				name: "banner.png",
				size: data.length,
			},
			overrideAccess: true,
		})) as unknown as Doc;
		const result = await mcp.call("patchDocument", {
			collection: "banners",
			id,
			locale: "en",
			patches: [{ op: "replace", path: "/focalX", value: 10 }],
		});

		expect(result.isError).toBe(true);
		expect(JSON.stringify(result.data["problems"])).toContain(
			"focal point turned off",
		);
	});

	it("refuses an image for a document without a file", async () => {
		const result = await mcp.call("getDocument", {
			collection: "pages",
			id: 1,
			image: true,
		});

		expect(result.isError).toBe(true);
	});
});
