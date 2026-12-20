import { APIError } from "payload";

import type { McpxChangeFailureReason } from "./changes/protocol.js";
import type { McpxErrorCode } from "./result.js";

/**
 * The code for an HTTP status: client errors the caller can fix are `invalid`,
 * server errors other than 503 and 504 are `internal`.
 */
export const codeOfStatus = (status: number): McpxErrorCode => {
	if (status === 401 || status === 403) {
		return "forbidden";
	}

	if (status === 404) {
		return "notFound";
	}

	// 423 is a document locked by another user.
	if (status === 409 || status === 423) {
		return "conflict";
	}

	if (status === 503 || status === 504) {
		return "unavailable";
	}

	return status >= 400 && status < 500 ? "invalid" : "internal";
};

/**
 * The code for a thrown error. Payload's public errors, `ValidationError`
 * included, map by status; anything else is `internal`.
 */
export const codeOf = (error: unknown): McpxErrorCode =>
	error instanceof APIError && error.isPublic
		? codeOfStatus(error.status)
		: "internal";

/**
 * The change failure reason for a code. `notFound` reads as `forbidden`, so a
 * proposal does not learn whether a document exists.
 */
export const reasonOfCode = (code: unknown): McpxChangeFailureReason => {
	switch (code) {
		case "forbidden":
		case "notFound":
			return "forbidden";
		case "stale":
		case "internal":
		case "noTransactions":
		case "transactionLost":
			return code;
		default:
			return "invalid";
	}
};
