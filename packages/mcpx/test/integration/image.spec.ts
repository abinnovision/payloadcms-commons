import { payloadMajor } from "@internal/test-utils/payload-major";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";
import { MEDIA_DIR } from "../fixtures/collections.js";

import type { McpClient } from "./helpers/mcp.js";
import type { Booted } from "./helpers/payload.js";
import type { CollectionConfig } from "payload";

const PICTURES_DIR = join(
	tmpdir(),
	`mcpx-fixture-pictures-v${String(payloadMajor())}`,
);

const pictures: CollectionConfig = {
	slug: "pictures",
	upload: { staticDir: PICTURES_DIR, mimeTypes: ["image/*"] },
	fields: [{ name: "alt", type: "text" }],
};

const solid = (width: number, height: number) =>
	sharp({
		create: { width, height, channels: 3, background: "red" },
	});

describe("getDocument image through MCP", () => {
	let booted: Booted;
	let mcp: McpClient;

	beforeAll(async () => {
		booted = await bootPayload({
			key: "mcpx-image",
			collections: [pictures],
			// Payload 3 lends mcpx its own sharp; Payload 4 has none to lend.
			...(payloadMajor() === 4
				? { plugin: { collections: { pictures: true }, sharp } }
				: { plugin: { collections: { pictures: true } }, sharp }),
		});

		mcp = createMcpClient(booted, (await seedConnection(booted.payload)).key);
	});

	afterAll(async () => {
		await booted.payload.destroy();
		await Promise.all(
			[PICTURES_DIR, MEDIA_DIR].map((dir) =>
				rm(dir, { recursive: true, force: true }),
			),
		);
	});

	// The image `getDocument` returns for a new picture.
	const imageOf = async (data: Buffer, mimetype: string, name: string) => {
		const { id } = (await booted.payload.create({
			collection: "pictures" as never,
			data: { alt: name },
			file: { data, mimetype, name, size: data.length },
			overrideAccess: true,
		})) as unknown as { id: number | string };
		const { body } = await mcp.rpc("tools/call", {
			name: "getDocument",
			arguments: { collection: "pictures", id, image: true },
		});
		const content = (body.result?.content ?? []) as unknown as {
			type: string;
			data?: string;
			mimeType?: string;
		}[];
		const image = content.find((block) => block.type === "image");

		expect(body.result?.isError).not.toBe(true);

		const meta = await sharp(Buffer.from(image?.data ?? "", "base64"), {
			animated: true,
		}).metadata();

		return {
			mimeType: image?.mimeType,
			width: meta.width,
			height: meta.height,
			pages: meta.pages ?? 1,
		};
	};

	it("scales a wide PNG to 1568 pixels as WebP", async () => {
		const data = await solid(2400, 1200).png().toBuffer();

		expect(await imageOf(data, "image/png", "wide.png")).toEqual({
			mimeType: "image/webp",
			width: 1568,
			height: 784,
			pages: 1,
		});
	});

	it("turns a JPEG upright as its EXIF orientation says", async () => {
		const data = await solid(3000, 2000)
			.jpeg()
			.withMetadata({ orientation: 6 })
			.toBuffer();

		expect(await imageOf(data, "image/jpeg", "turned.jpg")).toEqual({
			mimeType: "image/jpeg",
			width: 1045,
			height: 1568,
			pages: 1,
		});
	});

	it("never enlarges a small image", async () => {
		const data = await solid(200, 100).png().toBuffer();

		expect(await imageOf(data, "image/png", "small.png")).toEqual({
			mimeType: "image/webp",
			width: 200,
			height: 100,
			pages: 1,
		});
	});

	it("shows the first frame of an animated GIF", async () => {
		const frame = (background: string) =>
			sharp({ create: { width: 100, height: 50, channels: 3, background } })
				.png()
				.toBuffer();
		const data = await sharp([await frame("red"), await frame("blue")], {
			join: { animated: true },
		})
			.gif()
			.toBuffer();

		expect(await imageOf(data, "image/gif", "animated.gif")).toEqual({
			mimeType: "image/webp",
			width: 100,
			height: 50,
			pages: 1,
		});
	});
});
