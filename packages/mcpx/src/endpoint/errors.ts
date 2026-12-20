import { APIError, ValidationError } from "payload";

import { codeOf } from "../error-code.js";
import { toolError } from "../result.js";
import { pointerFromPayloadPath } from "../schema/index.js";

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Payload } from "payload";

type Logger = Payload["logger"];

/**
 * A JSON-RPC error response for failures that happen before the MCP server
 * is involved (auth, method, body parsing).
 */
export const jsonRpcError = (args: {
	status: number;
	code: number;
	message: string;
	headers?: HeadersInit;
}): Response => {
	const headers = new Headers(args.headers);

	headers.set("content-type", "application/json");

	return new Response(
		JSON.stringify({
			jsonrpc: "2.0",
			id: null,
			error: { code: args.code, message: args.message },
		}),
		{ status: args.status, headers },
	);
};

/**
 * Payload's public errors keep their message and status. A `ValidationError`
 * also surfaces its per-field detail, with each path as a JSON Pointer like
 * every other path this plugin reports. Anything else is logged and reported as
 * an internal error, so no stack or driver message reaches the client.
 */
export const toToolError = (error: unknown, logger: Logger): CallToolResult => {
	if (error instanceof ValidationError) {
		return toolError("invalid", error.message, {
			status: error.status,
			validationErrors: error.data.errors.map((entry) => ({
				...entry,
				path: pointerFromPayloadPath(entry.path),
			})),
		});
	}

	if (error instanceof APIError && error.isPublic) {
		return toolError(codeOf(error), error.message, { status: error.status });
	}

	logger.error({ err: error, msg: "[payloadcms-mcpx] Tool call failed." });

	return toolError("internal", "Internal error");
};
