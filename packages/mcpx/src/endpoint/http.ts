import { leaseKvSlug } from "../leases/lease.js";

import type { PayloadRequest } from "payload";

export const respond = (status: number, body: unknown): Response =>
	Response.json(body, { status });

/**
 * The body, `null` once it passes `max` bytes, or `undefined` when there is
 * none. A declared length over `max` is refused unread. A chunked body
 * declares none, so bytes are counted as they arrive and reading stops at
 * `max`.
 */
export const readCapped = async (
	req: PayloadRequest,
	max: number,
): Promise<Buffer | null | undefined> => {
	if (Number(req.headers.get("content-length")) > max) {
		return null;
	}

	if (!req.body) {
		return undefined;
	}

	const chunks: Uint8Array[] = [];
	let size = 0;

	// Returning from inside the loop cancels the stream.
	for await (const chunk of req.body) {
		size += chunk.byteLength;

		if (size > max) {
			return null;
		}

		chunks.push(chunk);
	}

	return Buffer.concat(chunks);
};

/**
 * The lease KV slug where uploads and downloads are possible:
 * the KV is database-backed.
 */
export const leasesAvailable = (req: PayloadRequest): string | undefined =>
	leaseKvSlug(req.payload.config);
