import { isolateObjectProperty } from "payload";

import type { PayloadRequest, SanitizedCollectionConfig } from "payload";

type Data = Record<string, unknown>;

interface FocalPoint {
	x: unknown;
	y: unknown;
}

const inRange = (value: unknown): boolean =>
	value === null ||
	value === undefined ||
	(typeof value === "number" && value >= 0 && value <= 100);

/**
 * Whether Payload 3 has `sharp` to re-crop with. It then rewrites the size
 * files under the names the live document serves. Payload 4 takes no `sharp`.
 */
export const hasSharp = (req: PayloadRequest): boolean =>
	(req.payload.config as { sharp?: unknown }).sharp !== undefined;

// Payload adds `focalX` and `focalY` with a focal point or with image sizes.
const hasFocalFields = (config: SanitizedCollectionConfig): boolean =>
	config.flattenedFields.some((field) => field.name === "focalX");

/**
 * Whether Payload applies a focal point to the collection's image sizes.
 */
export const hasFocalPoint = (config: SanitizedCollectionConfig): boolean =>
	hasFocalFields(config) && config.upload.focalPoint !== false;

/**
 * Splits the focal point off the write data. Payload re-crops the image sizes
 * only for a focal point in `req.query.uploadEdits`, and skips the re-crop
 * when `data` already carries the new values, so `focalPoint` is set only when
 * it differs from `current`.
 */
export const focalPointWrite = (
	config: SanitizedCollectionConfig,
	current: Data,
	data: Data,
): { data: Data; focalPoint?: FocalPoint } | { problems: string[] } => {
	if (!hasFocalFields(config)) {
		return { data };
	}

	const { focalX, focalY, ...rest } = data;

	if (focalX === current["focalX"] && focalY === current["focalY"]) {
		return { data: rest };
	}

	if (!hasFocalPoint(config)) {
		return {
			problems: [`/focalX: "${config.slug}" has the focal point turned off.`],
		};
	}

	const problems = (
		[
			["/focalX", focalX],
			["/focalY", focalY],
		] as const
	).flatMap(([pointer, value]) =>
		inRange(value) ? [] : [`${pointer}: must be a number from 0 to 100`],
	);

	return problems.length > 0
		? { problems }
		: { data: rest, focalPoint: { x: focalX, y: focalY } };
};

/**
 * A copy of `req` for one upload write, whose query carries the focal point
 * as Payload's `uploadEdits` and no other upload edit, so a `?uploadEdits` on
 * the MCP URL cannot crop the file. The copy keeps the request shared by
 * concurrent calls untouched.
 */
export const uploadEditsRequest = (
	req: PayloadRequest,
	focalPoint: FocalPoint | undefined,
): PayloadRequest => {
	const derived = isolateObjectProperty(req, "query");
	const query = Object.fromEntries(
		Object.entries(req.query).filter(([key]) => key !== "uploadEdits"),
	);

	derived.query = focalPoint
		? { ...query, uploadEdits: { focalPoint } }
		: query;

	return derived;
};
