import { describe, expect, it, vi } from "vitest";

import { configSharp, imageContent } from "./image.js";

import type { McpxSharp, McpxBuiltinEnv } from "../types.js";
import type { PayloadRequest } from "payload";

const PIXEL = Buffer.from("pixel");

const envWith = (sharp: McpxSharp | null) => {
	const handler = vi.fn(() => Promise.resolve(new Response(PIXEL)));
	const warn = vi.fn();
	const req = {
		payload: {
			config: {},
			logger: { warn },
			collections: {
				media: {
					config: {
						endpoints: [{ method: "get", path: "/file/:filename", handler }],
					},
				},
			},
		},
	} as unknown as PayloadRequest;

	return { env: { req, sharp } as unknown as McpxBuiltinEnv, handler, warn };
};

const png = (filesize: number) => ({
	filename: "a.png",
	mimeType: "image/png",
	filesize,
});

describe("configSharp", () => {
	it("reads the sharp of the config", () => {
		const sharp = vi.fn();
		const req = { payload: { config: { sharp } } } as unknown as PayloadRequest;

		expect(configSharp(req)).toBe(sharp);
	});

	it("is null without one", () => {
		const req = { payload: { config: {} } } as unknown as PayloadRequest;

		expect(configSharp(req)).toBeNull();
	});
});

describe("imageContent", () => {
	it("refuses an original over 3.75 MB without sharp, before fetching it", async () => {
		const { env, handler } = envWith(null);

		await expect(
			imageContent(env, "media", png(4 * 1024 * 1024)),
		).resolves.toBeUndefined();
		expect(handler).not.toHaveBeenCalled();
	});

	it("shows the original when sharp fails", async () => {
		const sharp = vi.fn(() => {
			throw new Error("unsupported image");
		}) as unknown as McpxSharp;
		const { env, warn } = envWith(sharp);

		await expect(imageContent(env, "media", png(5))).resolves.toEqual({
			type: "image",
			data: PIXEL.toString("base64"),
			mimeType: "image/png",
		});
		expect(warn).toHaveBeenCalledOnce();
	});
});
