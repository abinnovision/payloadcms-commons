import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { APIError } from "payload";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { mcpxUpstream } from "./index.js";
import { scopeFor } from "../../test/builders/scope.js";
import {
	NOTES_TOOLS,
	serveNotesUpstream,
} from "../../test/builders/upstream.js";
import { createMcpServer, prepareTools } from "../endpoint/server.js";

import type { McpxUpstreamConfig } from "./index.js";
import type { NormalizedOptions } from "../options.js";
import type { McpxAnyTool } from "../types.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { PayloadRequest } from "payload";

let upstream: Awaited<ReturnType<typeof serveNotesUpstream>>;
let logged: { level: string; entry: unknown }[];

beforeAll(async () => {
	upstream = await serveNotesUpstream();
});

beforeEach(() => {
	upstream.calls.length = 0;
	upstream.tools = NOTES_TOOLS;
	upstream.down = false;
	upstream.connects = 0;
	logged = [];
});

afterEach(() => {
	vi.useRealTimers();
});

// Moves the clock past the default cache TTL; only `Date` is faked.
const expireCache = (): void => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(Date.now() + 300_001);
};

const loggedAt = (level: string): string[] =>
	logged
		.filter((line) => line.level === level)
		.map((line) =>
			typeof line.entry === "string" ? line.entry : JSON.stringify(line.entry),
		);

afterAll(() => {
	upstream.close();
});

const notes = (overrides: Partial<McpxUpstreamConfig> = {}): McpxAnyTool[] =>
	mcpxUpstream({
		name: "notes",
		url: upstream.url,
		headers: (req) => ({ authorization: `Bearer key-${String(req.user?.id)}` }),
		tools: { find_notes: true, save_note: true },
		...overrides,
	});

/**
 * An MCP client on the mcpx server for `tools`, granted `granted`, acting as
 * user 7 on a request that carries its own client credentials. Prepares the
 * tools first, as the endpoint does.
 */
const connect = async (
	tools: McpxAnyTool[],
	granted = tools.map((tool) => tool.name),
): Promise<Client> => {
	const options = {
		tools,
		serverInfo: { name: "mcpx", version: "0" },
		diagnostics: false,
	} as unknown as NormalizedOptions;
	const req = {
		user: { id: 7 },
		headers: new Headers({ authorization: "Bearer client-secret" }),
		payload: {
			logger: {
				error: (entry: unknown) => logged.push({ level: "error", entry }),
				warn: (entry: unknown) => logged.push({ level: "warn", entry }),
				debug: (entry: unknown) => logged.push({ level: "debug", entry }),
			},
		},
	} as unknown as PayloadRequest;
	const scope = scopeFor(options, {
		tools: Object.fromEntries(granted.map((name) => [name, true])),
	});
	await prepareTools({ ...scope, req }, options);

	const server = createMcpServer({ ...scope, req }, options);
	const client = new Client({ name: "test", version: "0" });
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();

	await server.connect(serverSide);
	await client.connect(clientSide);

	return client;
};

const listedNames = async (
	tools: McpxAnyTool[],
	granted?: string[],
): Promise<string[]> =>
	(await (await connect(tools, granted)).listTools()).tools.map(
		(tool) => tool.name,
	);

const call = async (
	tools: McpxAnyTool[],
	name: string,
	args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string }> => {
	const result = (await (
		await connect(tools)
	).callTool({ name, arguments: args })) as CallToolResult;
	const [first] = result.content;

	return {
		isError: result.isError === true,
		text: first?.type === "text" ? first.text : "",
	};
};

describe("mcpxUpstream at startup", () => {
	it("prefixes PascalCase names, splitting on _, - and ., unless renamed", () => {
		const tools = notes({
			tools: {
				find_notes: true,
				"notes.list-all": true,
				save_note: { name: "keepNote" },
			},
		});

		expect(tools.map((tool) => tool.name)).toEqual([
			"notesFindNotes",
			"notesNotesListAll",
			"keepNote",
		]);
	});

	it("refuses omit without a call to set the omitted arguments", () => {
		expect(() => notes({ tools: { find_notes: { omit: ["owner"] } } })).toThrow(
			/"find_notes" omits arguments, but no `call` sets them/,
		);
	});
});

describe("mcpxUpstream listing", () => {
	it("lists a granted tool on a cold cache with the upstream's schema and annotations, and hides an ungranted one", async () => {
		const { tools } = await (
			await connect(notes(), ["notesFindNotes"])
		).listTools();

		const names = tools.map((tool) => tool.name);

		expect(names).toContain("notesFindNotes");
		expect(names).not.toContain("notesSaveNote");
		expect(tools.find((tool) => tool.name === "notesFindNotes")).toMatchObject({
			description: "Finds notes.",
			annotations: { readOnlyHint: true },
			inputSchema: {
				properties: { query: { type: "string" }, owner: { type: "string" } },
				required: ["query"],
				additionalProperties: false,
			},
		});
		expect(upstream.connects).toBe(1);
	});

	it("does not contact the upstream for a connection granted none of its tools", async () => {
		const names = await listedNames(notes(), []);

		expect(names).toContain("listCapabilities");
		expect(names).not.toContain("notesFindNotes");
		expect(upstream.connects).toBe(0);
	});

	it("serves an expired cache at once and picks up a changed schema in the background", async () => {
		const tools = notes();
		const findProperties = async (): Promise<unknown> =>
			(await (await connect(tools)).listTools()).tools.find(
				(tool) => tool.name === "notesFindNotes",
			)?.inputSchema.properties;

		await findProperties();
		upstream.tools = NOTES_TOOLS.map((tool) =>
			tool.name === "find_notes"
				? {
						...tool,
						inputSchema: {
							type: "object",
							properties: { tag: { type: "string" } },
						},
					}
				: tool,
		);
		expireCache();

		expect(await findProperties()).toHaveProperty("query");

		await vi.waitFor(async () => {
			expect(await findProperties()).toEqual({ tag: { type: "string" } });
		});
		expect(upstream.connects).toBe(2);
	});

	it("skips a listing without starting the backoff when headers throws", async () => {
		let credentials = false;
		const tools = notes({
			headers: () => {
				if (!credentials) {
					throw new APIError("No key for this user.", 403, undefined, true);
				}

				return { authorization: "Bearer key-7" };
			},
		});

		expect(await listedNames(tools)).not.toContain("notesFindNotes");
		expect(upstream.connects).toBe(0);
		expect(loggedAt("debug")).toHaveLength(1);

		credentials = true;

		expect(await listedNames(tools)).toContain("notesFindNotes");
		expect(upstream.connects).toBe(1);
	});

	it("skips a listing without starting the backoff when the upstream refuses the key", async () => {
		let key = "revoked";
		const tools = notes({
			headers: () => ({ authorization: `Bearer ${key}` }),
		});

		expect(await listedNames(tools)).not.toContain("notesFindNotes");
		expect(loggedAt("debug")).toHaveLength(1);
		expect(loggedAt("error")).toHaveLength(0);

		key = "key-7";

		expect(await listedNames(tools)).toContain("notesFindNotes");
		expect(upstream.connects).toBe(2);
	});

	it("hides the tools of a down upstream, keeps the builtins and backs off", async () => {
		upstream.down = true;

		const tools = notes();
		const names = await listedNames(tools);

		expect(names).toContain("listCapabilities");
		expect(names).not.toContain("notesFindNotes");

		await listedNames(tools);

		expect(upstream.connects).toBe(1);
		expect(loggedAt("error")).toHaveLength(1);
	});

	it("keeps serving the stale cache when a refresh fails", async () => {
		const tools = notes();

		await listedNames(tools);
		upstream.down = true;
		expireCache();

		expect(await listedNames(tools)).toContain("notesFindNotes");

		await vi.waitFor(() => {
			expect(loggedAt("error")).toHaveLength(1);
		});

		// Backing off: the failed refresh is not retried yet.
		expect(await listedNames(tools)).toContain("notesFindNotes");
		expect(upstream.connects).toBe(2);
	});

	it("hides an allowlisted tool the upstream does not offer", async () => {
		const names = await listedNames(
			notes({ tools: { find_notes: true, delete_notes: true } }),
		);

		expect(names).toContain("notesFindNotes");
		expect(names).not.toContain("notesDeleteNotes");
		expect(loggedAt("warn")).toEqual([
			expect.stringContaining('"delete_notes" is not offered by the upstream'),
		]);
	});

	it.each([
		["anyOf", { type: "object", anyOf: [{ type: "object" }] }],
		["oneOf", { type: "object", oneOf: [{ type: "object" }] }],
		["allOf", { type: "object", allOf: [{ type: "object" }] }],
		[
			"patternProperties",
			{ type: "object", patternProperties: { "^x": { type: "string" } } },
		],
		[
			"an unresolved $ref",
			{ type: "object", properties: { a: { $ref: "#/$defs/missing" } } },
		],
		[
			"a schema-valued additionalProperties",
			{ type: "object", additionalProperties: { type: "string" } },
		],
	])("hides a tool whose root schema has %s", async (_, inputSchema) => {
		upstream.tools = [
			{ name: "odd", inputSchema: inputSchema as Tool["inputSchema"] },
		];

		expect(await listedNames(notes({ tools: { odd: true } }))).not.toContain(
			"notesOdd",
		);
		expect(loggedAt("warn")).toEqual([
			expect.stringContaining(
				'"odd" has an input schema that is not a plain object',
			),
		]);
	});

	it.each(["ownr", "toString"])(
		"hides a tool and logs an error when the upstream lacks the omit key %s",
		async (key) => {
			const names = await listedNames(
				notes({ tools: { find_notes: { omit: [key], call: (args) => args } } }),
			);

			expect(names).not.toContain("notesFindNotes");
			expect(loggedAt("error")).toEqual([
				expect.stringContaining(
					`"find_notes" has no argument "${key}" to omit`,
				),
			]);
		},
	);
});

describe("mcpxUpstream calls", () => {
	it("forwards a free-form nested object and passes the upstream result through", async () => {
		const result = await call(notes(), "notesSaveNote", {
			text: "hi",
			meta: { anything: 1 },
		});

		expect(result).toEqual({
			isError: false,
			text: JSON.stringify({ args: { text: "hi", meta: { anything: 1 } } }),
		});
	});

	it("passes an upstream error result through", async () => {
		const result = await call(notes(), "notesFindNotes", { query: "fail" });

		expect(result.isError).toBe(true);
		expect(JSON.parse(result.text)).toEqual({ args: { query: "fail" } });
	});

	it("returns a JSON-RPC error of the upstream as an error result", async () => {
		const result = await call(notes(), "notesFindNotes", { query: "invalid" });

		expect(result.isError).toBe(true);
		expect(JSON.parse(result.text)).toMatchObject({
			error: expect.stringMatching(/^MCP error -32602: .*Invalid query\.$/),
		});
		expect(logged).toHaveLength(0);
	});

	it("hides an omitted argument, rejects it when sent and sends what call sets", async () => {
		const tools = notes({
			tools: {
				find_notes: {
					omit: ["owner"],
					call: (args, { req }) => ({
						...args,
						owner: `user:${String(req.user?.id)}`,
					}),
				},
			},
		});
		const client = await connect(tools);
		const [listed] = (await client.listTools()).tools;

		expect(listed?.inputSchema.properties).not.toHaveProperty("owner");

		const rejected = await call(tools, "notesFindNotes", {
			query: "a",
			owner: "user:1",
		});

		expect(rejected.isError).toBe(true);
		expect(upstream.calls).toHaveLength(0);

		await call(tools, "notesFindNotes", { query: "a" });

		expect(upstream.calls[0]?.args).toEqual({ query: "a", owner: "user:7" });
	});

	it("runs the upstream call before the tool's own", async () => {
		const order: string[] = [];
		const tools = notes({
			call: (args) => {
				order.push("upstream");

				return args;
			},
			tools: {
				find_notes: {
					call: (args) => {
						order.push("tool");

						return args;
					},
				},
			},
		});

		await call(tools, "notesFindNotes", { query: "a" });

		expect(order).toEqual(["upstream", "tool"]);
	});

	it("sends nothing upstream when call refuses with a public APIError", async () => {
		const tools = notes({
			call: () => {
				throw new APIError("Not for you.", 403, undefined, true);
			},
		});
		const result = await call(tools, "notesFindNotes", { query: "a" });

		expect(result.isError).toBe(true);
		expect(JSON.parse(result.text)).toMatchObject({ error: "Not for you." });
		expect(upstream.calls).toHaveLength(0);
	});

	it("sends the headers built from req and none of the client's", async () => {
		await call(notes(), "notesFindNotes", { query: "a" });

		expect(upstream.calls[0]?.headers.get("authorization")).toBe(
			"Bearer key-7",
		);
	});

	it("refuses a header value with CR or LF and sends nothing", async () => {
		let value = "7";
		const tools = notes({ headers: () => ({ "x-user": value }) });

		await listedNames(tools);
		value = "7\r\nx-role: admin";

		const result = await call(tools, "notesFindNotes", { query: "a" });

		expect(result.isError).toBe(true);
		expect(upstream.calls).toHaveLength(0);
	});

	it("reports a timeout", async () => {
		const result = await call(notes({ timeoutMs: 200 }), "notesFindNotes", {
			query: "slow",
		});

		expect(result.isError).toBe(true);
		expect(JSON.parse(result.text)).toEqual({
			error: 'Upstream "notes" timed out.',
		});
	});

	it("reports an unavailable upstream without its URL and logs the cause", async () => {
		const tools = notes();

		await listedNames(tools);
		upstream.down = true;

		const result = await call(tools, "notesFindNotes", { query: "a" });

		expect(result.isError).toBe(true);
		expect(JSON.parse(result.text)).toEqual({
			error: 'Upstream "notes" is unavailable.',
		});
		expect(loggedAt("error")).toHaveLength(1);
	});
});
