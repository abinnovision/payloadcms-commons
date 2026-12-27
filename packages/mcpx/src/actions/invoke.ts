import { APIError, getDataLoader, isolateObjectProperty } from "payload";

import { codeOfStatus } from "../error-code.js";
import { propOf } from "../guards.js";
import { jsonResult, toolError } from "../result.js";
import { validateWriteValue } from "../schema/index.js";

import type { McpxAction } from "../action.js";
import type { DocumentId } from "../entity.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PayloadRequest } from "payload";

const RESPONSE_CHARS_LIMIT = 1024 * 1024;

/*
 * The request properties a handler reads or a local API call writes. Held on
 * the derived request, so none of it reaches the MCP request.
 */
const ISOLATED_KEYS: (keyof PayloadRequest)[] = [
	"body",
	"data",
	"json",
	"text",
	"method",
	"routeParams",
	"query",
	"searchParams",
	"user",
	"locale",
	"fallbackLocale",
	"context",
	"transactionID",
	"responseHeaders",
	"file",
	"payloadDataLoader",
];

type Validate = (
	value: unknown,
	options: Record<string, unknown>,
) => Promise<string | true> | string | true;

/**
 * The request an action's handler sees: the MCP request with the user and
 * `req.context.mcpx` it carries, `args` as its body (and query, for GET),
 * and a transaction and data loader of its own.
 */
export const actionRequest = (
	req: PayloadRequest,
	action: McpxAction,
	args: Record<string, unknown>,
	target: { id?: DocumentId | undefined; locale?: string | undefined },
): PayloadRequest => {
	const { localization } = req.payload.config;
	const { id, locale } = target;

	if (
		locale !== undefined &&
		!(localization && localization.localeCodes.includes(locale))
	) {
		throw new APIError(`Locale "${locale}" is not configured.`, 400);
	}

	const derived = isolateObjectProperty(req, ISOLATED_KEYS);
	const get = action.method === "get";

	// Assigned through the proxy, which keeps every isolated key off `req`.
	Object.assign(derived, {
		body: null,
		data: args,
		json: () => Promise.resolve(args),
		text: () => Promise.resolve(JSON.stringify(args)),
		method: action.method.toUpperCase(),
		routeParams: {
			...(id === undefined ? {} : { id: String(id) }),
			[action.kind]: action.slug,
		},
		// Always assigned: Payload writes `req.query.depth` in place.
		query: get ? args : {},
		searchParams: new URLSearchParams(
			get
				? Object.entries(args).flatMap(([key, value]) =>
						["string", "number", "boolean"].includes(typeof value)
							? [[key, String(value)]]
							: [],
					)
				: [],
		),
		...(locale === undefined ? {} : { locale }),
		context: { ...req.context },
		transactionID: undefined,
		responseHeaders: new Headers(),
		file: undefined,
	});

	derived.payloadDataLoader = getDataLoader(derived);

	return derived;
};

/**
 * Shape problems first (unknown names, read-only fields), then the sanitized
 * validator of each top-level field that has one, which also checks
 * `required`. Values inside groups and arrays are shape-checked only. Each
 * problem starts with the JSON Pointer of its argument.
 */
export const validateActionArgs = async (
	req: PayloadRequest,
	action: McpxAction,
	args: Record<string, unknown>,
	id: DocumentId | undefined,
): Promise<string[]> => {
	if (action.fields.length === 0) {
		return Object.keys(args).map(
			(key) => `/${key}: this action takes no arguments.`,
		);
	}

	const problems = validateWriteValue(
		req.payload.config,
		{ pointer: "", resolution: { fields: action.fields, prefix: [] } },
		args,
	);

	for (const field of action.fields) {
		if (!("validate" in field) || typeof field.validate !== "function") {
			continue;
		}

		/*
		 * Without `collectionSlug`: the email validator would apply the login
		 * rules of an auth collection.
		 */
		// eslint-disable-next-line no-await-in-loop
		const result = await (field.validate as Validate)(args[field.name], {
			req,
			data: args,
			siblingData: args,
			id,
			operation: "update",
			path: [field.name],
			event: "submit",
			preferences: { fields: {} },
		});

		if (typeof result === "string") {
			problems.push(`/${field.name}: ${result}`);
		}
	}

	return problems;
};

/**
 * Maps a handler's response. Only JSON is read, up to 1 MB; anything else is
 * refused with its body cancelled unread. Response headers are dropped.
 */
export const actionResult = async (
	response: unknown,
): Promise<CallToolResult> => {
	if (!(response instanceof Response)) {
		throw new TypeError("The action handler did not return a Response.");
	}

	// The caller must not take an action that ran for one that did not.
	const unreadable = (ran: string, otherwise: string): CallToolResult =>
		toolError(
			"internal",
			response.ok ? `The action ran, but its response ${ran}.` : otherwise,
			{ status: response.status },
		);

	const type = response.headers.get("content-type") ?? "";

	if (type.split(";")[0]?.trim().toLowerCase() !== "application/json") {
		await response.body?.cancel();

		return unreadable("is not JSON", "Action returned a non-JSON response.");
	}

	const text = await response.text();

	if (text.length > RESPONSE_CHARS_LIMIT) {
		return unreadable(
			"is over the 1 MB limit",
			"Action response too large: the limit is 1 MB.",
		);
	}

	let body: unknown;

	try {
		body = text === "" ? null : JSON.parse(text);
	} catch {
		return unreadable("is invalid JSON", "Action returned invalid JSON.");
	}

	if (response.ok) {
		return jsonResult(body);
	}

	const errors = propOf(body, "errors");
	const message =
		propOf(body, "message") ??
		(Array.isArray(errors) ? propOf(errors[0], "message") : undefined) ??
		response.statusText;

	return toolError(
		codeOfStatus(response.status),
		typeof message === "string" && message !== ""
			? message
			: `Action failed with status ${String(response.status)}.`,
		{ status: response.status },
	);
};
