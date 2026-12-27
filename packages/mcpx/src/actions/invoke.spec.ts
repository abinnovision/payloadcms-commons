import { APIError } from "payload";
import { beforeAll, describe, expect, it } from "vitest";

import { collectActions } from "./collect.js";
import { actionRequest, actionResult, validateActionArgs } from "./invoke.js";
import { entity } from "../../test/builders/env.js";
import { parseResult } from "../result.js";

import type { McpxAction } from "../action.js";
import type { Endpoint, PayloadRequest, SanitizedConfig } from "payload";

const handler = (): Response => Response.json({});

const ENDPOINTS: Endpoint[] = [
	{
		path: "/:id/translate",
		method: "post",
		handler,
		custom: {
			mcpx: {
				name: "translate",
				description: "Translate",
				fields: [
					{ name: "target", type: "text", required: true },
					{ name: "tone", type: "select", options: ["formal", "casual"] },
					{
						name: "options",
						type: "group",
						fields: [{ name: "dryRun", type: "checkbox" }],
					},
				],
			},
		},
	},
	{
		path: "/search",
		method: "get",
		handler,
		custom: { mcpx: { name: "search", description: "Search" } },
	},
];

let translate: McpxAction;
let search: McpxAction;

beforeAll(async () => {
	const { actions } = await collectActions(
		{
			collections: [{ slug: "posts", endpoints: ENDPOINTS }],
			globals: [],
			endpoints: [],
		} as unknown as SanitizedConfig,
		{ actionsEnabled: true, collections: [entity("posts")], globals: [] },
	);

	[translate, search] = actions as [McpxAction, McpxAction];
});

const payload = { config: { localization: { localeCodes: ["en", "de"] } } };

// What Payload sets on a request, besides what a `Request` carries itself.
const custom = () => ({
	payload,
	user: { id: 1, collection: "users" },
	context: { mcpx: { scopes: new Set<string>() } },
	data: { original: true },
	query: { original: true },
	routeParams: { original: true },
	locale: "en",
	fallbackLocale: "en",
	transactionID: "outer",
	responseHeaders: new Headers({ "x-outer": "1" }),
	payloadDataLoader: { outer: true },
	file: { name: "outer" },
	t: (key: string) => key,
});

const REQUESTS: [string, () => PayloadRequest][] = [
	[
		"a plain local request",
		() =>
			({
				...custom(),
				method: "POST",
				json: () => Promise.resolve({ outer: true }),
				text: () => Promise.resolve("outer"),
				body: undefined,
			}) as unknown as PayloadRequest,
	],
	[
		"a Request-based request",
		() =>
			Object.assign(
				new Request("http://localhost/api/mcpx", {
					method: "POST",
					body: "{}",
					headers: { "x-test": "yes" },
				}),
				custom(),
			) as unknown as PayloadRequest,
	],
];

const KEYS = [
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
] as const;

describe.each(REQUESTS)("actionRequest on %s", (_, makeRequest) => {
	it("keeps every isolated key off the MCP request", async () => {
		const req = makeRequest();
		const before = Object.fromEntries(KEYS.map((key) => [key, req[key]]));
		const derived = actionRequest(
			req,
			translate,
			{ target: "de" },
			{
				id: 7,
				locale: "de",
			},
		);

		derived.context["local"] = true;
		derived.transactionID = "inner";
		await derived.json?.();

		expect(Object.fromEntries(KEYS.map((key) => [key, req[key]]))).toEqual(
			before,
		);
		expect(req.context).not.toHaveProperty("local");
	});

	it("carries the user and the stamp", () => {
		const req = makeRequest();
		const derived = actionRequest(req, translate, {}, { id: 7 });

		expect(derived.user).toBe(req.user);
		expect(derived.context.mcpx).toBe(req.context.mcpx);
		expect(derived.payload).toBe(req.payload);
	});

	it("keeps writes to the user and query off the MCP request", () => {
		const req = makeRequest();
		const { user, query } = req;
		const derived = actionRequest(req, translate, {}, { id: 7 });

		derived.query["depth"] = 1;
		derived.user = null;

		expect(req.query).toBe(query);
		expect(req.query).not.toHaveProperty("depth");
		expect(req.user).toBe(user);
	});

	it("hands the args on as the body, with a string id", async () => {
		const args = { target: "de" };
		const derived = actionRequest(makeRequest(), translate, args, {
			id: 7,
			locale: "de",
		});

		expect(derived.data).toBe(args);
		expect(derived.body).toBeNull();
		expect(await derived.json?.()).toBe(args);
		expect(await derived.text?.()).toBe(JSON.stringify(args));
		expect(derived.method).toBe("POST");
		expect(derived.routeParams).toEqual({ id: "7", collection: "posts" });
		expect(derived.locale).toBe("de");
		expect(derived.transactionID).toBeUndefined();
		expect(derived.file).toBeUndefined();
	});

	it("puts GET args in the query, scalars stringified", () => {
		const args = { q: "news", limit: 5, draft: true, nested: { a: 1 } };
		const derived = actionRequest(makeRequest(), search, args, {});

		expect(derived.method).toBe("GET");
		expect(derived.query).toBe(args);
		expect(derived.searchParams.toString()).toBe("q=news&limit=5&draft=true");
		expect(derived.routeParams).toEqual({ collection: "posts" });
	});

	it("gives a fresh response headers object and data loader", () => {
		const req = makeRequest();
		const derived = actionRequest(req, search, {}, {});

		derived.responseHeaders?.set("x-inner", "1");

		expect(derived.responseHeaders).not.toBe(req.responseHeaders);
		expect(req.responseHeaders?.has("x-inner")).toBe(false);
		expect(derived.payloadDataLoader).not.toBe(req.payloadDataLoader);
	});

	it("refuses a locale outside the config", () => {
		expect(() =>
			actionRequest(makeRequest(), search, {}, { locale: "fr" }),
		).toThrow(APIError);
	});
});

it("keeps the headers of a Request-based request readable", () => {
	const derived = actionRequest(REQUESTS[1]![1](), search, {}, {});

	expect(derived.headers.get("x-test")).toBe("yes");
});

describe("validateActionArgs", () => {
	const validate = (action: McpxAction, args: Record<string, unknown>) => {
		const req = REQUESTS[0]![1]();

		return validateActionArgs(
			actionRequest(req, action, args, {}),
			action,
			args,
			undefined,
		);
	};

	it("accepts valid args", async () => {
		await expect(
			validate(translate, {
				target: "de",
				tone: "formal",
				options: { dryRun: true },
			}),
		).resolves.toEqual([]);
	});

	it("reports unknown names, missing required fields and values outside the options", async () => {
		const problems = await validate(translate, { tone: "rude", extra: 1 });

		expect(problems).toHaveLength(3);
		expect(problems[0]).toMatch(/^\/extra: no such field/);
		expect(problems.some((problem) => problem.startsWith("/target: "))).toBe(
			true,
		);
		expect(problems.some((problem) => problem.startsWith("/tone: "))).toBe(
			true,
		);
	});

	it("refuses args where the action declares no fields", async () => {
		await expect(validate(search, {})).resolves.toEqual([]);
		await expect(validate(search, { q: "x" })).resolves.toEqual([
			"/q: this action takes no arguments.",
		]);
	});
});

describe("actionResult", () => {
	it("returns 2xx JSON as the result", async () => {
		const result = await actionResult(Response.json({ ok: true }));

		expect(result.isError).toBeUndefined();
		expect(parseResult(result)).toEqual({ ok: true });
	});

	it("returns non-2xx JSON as an error with its message and status", async () => {
		const result = await actionResult(
			Response.json({ errors: [{ message: "Nope" }] }, { status: 422 }),
		);
		const plain = await actionResult(
			Response.json({ message: "Teapot" }, { status: 418 }),
		);

		expect(result.isError).toBe(true);
		expect(parseResult(result)).toEqual({
			error: "Nope",
			code: "invalid",
			status: 422,
		});
		expect(parseResult(plain)).toEqual({
			error: "Teapot",
			code: "invalid",
			status: 418,
		});
	});

	it.each(["text/event-stream", "text/plain"])(
		"refuses %s with the body cancelled",
		async (type) => {
			let cancelled = false;
			const body = new ReadableStream({
				cancel: () => {
					cancelled = true;
				},
			});
			const result = await actionResult(
				new Response(body, { headers: { "content-type": type } }),
			);

			expect(parseResult(result)).toEqual({
				error: "The action ran, but its response is not JSON.",
				code: "internal",
				status: 200,
			});
			expect(cancelled).toBe(true);
		},
	);

	it("refuses JSON over 1 MB", async () => {
		const result = await actionResult(
			Response.json({ text: "x".repeat(1024 * 1024) }),
		);

		expect(parseResult(result)).toMatchObject({
			error: "The action ran, but its response is over the 1 MB limit.",
			code: "internal",
		});
	});

	it("refuses invalid JSON", async () => {
		const result = await actionResult(
			new Response("{", { headers: { "content-type": "application/json" } }),
		);

		expect(parseResult(result)).toMatchObject({
			error: "The action ran, but its response is invalid JSON.",
			code: "internal",
		});
	});

	it("does not say the action ran when a non-JSON response failed", async () => {
		const result = await actionResult(new Response("Down", { status: 502 }));

		expect(parseResult(result)).toEqual({
			error: "Action returned a non-JSON response.",
			code: "internal",
			status: 502,
		});
	});
});
