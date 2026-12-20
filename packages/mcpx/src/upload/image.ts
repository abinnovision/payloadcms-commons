import { isolateObjectProperty } from "payload";

import type { McpxSharp, McpxBuiltinEnv } from "../types.js";
import type { ImageContent } from "@modelcontextprotocol/sdk/types.js";
import type { PayloadRequest } from "payload";

// The types a vision model takes.
const IMAGE_TYPES: ReadonlySet<string> = new Set([
	"image/gif",
	"image/jpeg",
	"image/png",
	"image/webp",
]);

// 5 MB once base64 encoded, the most a client takes per image.
const MAX_BYTES = 3.75 * 1024 * 1024;

// Past this edge a client downscales anyway.
const LONGER_EDGE = 1568;

/**
 * The `sharp` of a Payload 3 config, or `null`. Payload 4 has none.
 */
export const configSharp = (req: PayloadRequest): McpxSharp | null => {
	const { sharp } = req.payload.config as { sharp?: unknown };

	return typeof sharp === "function" ? (sharp as McpxSharp) : null;
};

/**
 * The upload collections whose images this connection may view.
 */
export const imageSlugs = (env: McpxBuiltinEnv): string[] =>
	env.collections.readable.filter(
		(slug) =>
			env.exposure.collections.find((candidate) => candidate.slug === slug)
				?.isUpload === true,
	);

/*
 * The stored file, served by the collection's own `/file/:filename` endpoint
 * so Payload's file access and storage handlers apply.
 */
const fetchStoredFile = async (
	req: PayloadRequest,
	collection: string,
	filename: string,
	prefix: unknown,
): Promise<Response | undefined> => {
	const { endpoints } = req.payload.collections[collection]?.config ?? {};
	const endpoint = Array.isArray(endpoints)
		? endpoints.find(
				(candidate) =>
					candidate.method === "get" && candidate.path === "/file/:filename",
			)
		: undefined;

	if (!endpoint) {
		return undefined;
	}

	// A copy, so the request shared by concurrent calls stays untouched.
	const derived = isolateObjectProperty(req, ["routeParams", "searchParams"]);

	Object.assign(derived, {
		routeParams: { collection, filename },
		searchParams: new URLSearchParams(
			typeof prefix === "string" ? { prefix } : {},
		),
	});

	return await endpoint.handler(derived);
};

// An upright copy within the longer edge: JPEG stays JPEG, the rest becomes WebP, which keeps transparency.
const scale = async (
	sharp: McpxSharp,
	bytes: Buffer,
	mimeType: string,
): Promise<ImageContent> => {
	const resized = sharp(bytes).rotate().resize({
		width: LONGER_EDGE,
		height: LONGER_EDGE,
		fit: "inside",
		withoutEnlargement: true,
	});
	const jpeg = mimeType === "image/jpeg";
	const output = await (
		jpeg
			? resized.jpeg({ quality: 80 })
			: resized.webp({ quality: 90, smartSubsample: true })
	).toBuffer();

	return {
		type: "image",
		data: output.toString("base64"),
		mimeType: jpeg ? "image/jpeg" : "image/webp",
	};
};

/**
 * The image of an upload document as MCP image content: a scaled copy when
 * `sharp` is configured, else the original when it is small enough, else
 * `undefined`. Nothing is stored.
 */
export const imageContent = async (
	env: McpxBuiltinEnv,
	collection: string,
	doc: Record<string, unknown>,
): Promise<ImageContent | undefined> => {
	const { filename, mimeType, filesize, prefix } = doc;

	if (
		typeof filename !== "string" ||
		typeof mimeType !== "string" ||
		!IMAGE_TYPES.has(mimeType) ||
		(env.sharp === null &&
			(typeof filesize !== "number" || filesize > MAX_BYTES))
	) {
		return undefined;
	}

	const response = await fetchStoredFile(env.req, collection, filename, prefix);

	if (!response?.ok) {
		return undefined;
	}

	const bytes = Buffer.from(await response.arrayBuffer());

	if (env.sharp !== null) {
		try {
			const scaled = await scale(env.sharp, bytes, mimeType);

			if (scaled.data.length <= (MAX_BYTES * 4) / 3) {
				return scaled;
			}
		} catch (err) {
			env.req.payload.logger.warn({
				err,
				msg: `[payloadcms-mcpx] Could not scale "${filename}"; showing the original.`,
			});
		}
	}

	return bytes.length <= MAX_BYTES
		? { type: "image", data: bytes.toString("base64"), mimeType }
		: undefined;
};
