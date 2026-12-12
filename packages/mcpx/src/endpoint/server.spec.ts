import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { createMcpServer, prepareTools, runTool } from "./server.js";
import { scopeFor } from "../../test/builders/env.js";
import {
	media,
	pages,
	posts,
	tags,
	users,
} from "../../test/fixtures/collections.js";
import { buildFixtureConfig } from "../../test/fixtures/config.js";
import { banner, siteSettings } from "../../test/fixtures/globals.js";
import { isToolEnabled, toolInputSchema } from "../define-tool.js";
import { normalizeOptions } from "../options.js";
import { BUILTIN_TOOLS } from "../tools/builtin.js";

import type { NormalizedOptions } from "../options.js";
import type { McpxAnyTool, McpxToolEnv } from "../types.js";
import type { Config, PayloadRequest, SanitizedConfig } from "payload";

const FULL_KEY = {
	collections: {
		pages: { read: true, write: true },
		posts: { read: true, write: true },
		tags: { read: true },
	},
	tools: { echo: true, whichCollection: true },
};

const READ_ONLY_KEY = {
	collections: { pages: { read: true }, tags: { read: true } },
};

let config: SanitizedConfig;
let options: NormalizedOptions;
/**
 * Same config, but with globals exposed too.
 */
let withGlobals: NormalizedOptions;
/**
 * Same config, but with the upload collection exposed for write too.
 */
let withUpload: NormalizedOptions;

const schemaOf = (env: McpxToolEnv, name: string) => {
	const tool = BUILTIN_TOOLS.find((candidate) => candidate.name === name);

	if (!tool) {
		throw new Error(`Unknown tool ${name}`);
	}

	return z.toJSONSchema(toolInputSchema(tool, env)) as {
		additionalProperties?: boolean;
		properties: Record<string, Record<string, unknown>>;
		required?: string[];
	};
};

beforeAll(async () => {
	config = await buildFixtureConfig();

	/*
	 * Options are normalized against the raw config, before the plugin adds
	 * its own collection.
	 */
	const raw: Config = {
		secret: "",
		db: config.db,
		collections: [users, pages, posts, tags, media],
	};

	const collections = {
		pages: { publish: false },
		posts: { publish: false },
		tags: { write: false },
	} as const;
	const reserved = BUILTIN_TOOLS.map((tool) => tool.name);
	const tools = [
		{ name: "echo", description: "", handler: () => ({ content: [] }) },
	];

	options = normalizeOptions(raw, { collections, tools }, reserved);
	withUpload = normalizeOptions(
		raw,
		{
			collections: { ...collections, media: { publish: false } },
			tools,
		},
		reserved,
	);
	withGlobals = normalizeOptions(
		{ ...raw, globals: [siteSettings, banner] },
		{
			collections,
			globals: {
				"site-settings": { publish: false },
			},
			tools,
		},
		reserved,
	);
});

describe("builtin tool shapes", () => {
	it("limits collection enums to what the key may read or write", () => {
		const full = scopeFor(options, FULL_KEY, config);

		expect(
			schemaOf(full, "findDocuments").properties["collection"],
		).toMatchObject({ enum: ["pages", "posts", "tags"] });
		expect(
			schemaOf(full, "patchDocument").properties["collection"],
		).toMatchObject({ enum: ["pages", "posts"] });

		const readOnly = scopeFor(options, READ_ONLY_KEY, config);

		expect(
			schemaOf(readOnly, "describeSchema").properties["collection"],
		).toMatchObject({ enum: ["pages", "tags"] });
	});

	it("offers an upload collection with mimeTypes to createDocument, with a file", () => {
		const env = scopeFor(
			withUpload,
			{
				collections: {
					pages: { read: true, write: true },
					media: { read: true, write: true },
				},
			},
			config,
		);
		const create = schemaOf(env, "createDocument");

		expect(create.properties["collection"]).toMatchObject({
			enum: ["pages", "media"],
		});
		expect(create.properties).toHaveProperty("file");
		expect(schemaOf(env, "patchDocument").properties).toHaveProperty("file");
	});

	it("enables write tools only for keys that may write", () => {
		const enabled = (env: McpxToolEnv): string[] =>
			BUILTIN_TOOLS.filter((tool) => isToolEnabled(tool, env)).map(
				(tool) => tool.name,
			);

		expect(enabled(scopeFor(options, FULL_KEY, config))).toEqual([
			"listCapabilities",
			"describeSchema",
			"findDocuments",
			"getDocument",
			"findVersions",
			"patchDocument",
			"createDocument",
			"duplicateDocument",
			"validateDocument",
		]);
		expect(enabled(scopeFor(options, READ_ONLY_KEY, config))).toEqual([
			"listCapabilities",
			"describeSchema",
			"findDocuments",
			"getDocument",
			"findVersions",
		]);
		expect(enabled(scopeFor(options, {}, config))).toEqual([
			"listCapabilities",
		]);
	});

	it("leaves the version tool and arguments out for a key that reaches no exposed versions", () => {
		const env = scopeFor(
			options,
			{ collections: { tags: { read: true } } },
			config,
		);
		const names = BUILTIN_TOOLS.filter((tool) => isToolEnabled(tool, env)).map(
			(tool) => tool.name,
		);
		const { properties } = schemaOf(env, "getDocument");

		expect(names).not.toContain("findVersions");
		expect(properties).not.toHaveProperty("versionId");
		expect(properties).not.toHaveProperty("diffFrom");
	});

	it("offers the version arguments for a key that reaches an exposed entity", () => {
		const env = scopeFor(options, READ_ONLY_KEY, config);
		const { properties } = schemaOf(env, "getDocument");

		expect(properties).toHaveProperty("versionId");
		expect(properties).toHaveProperty("diffFrom");
		expect(schemaOf(env, "findVersions").properties).toHaveProperty("status");
	});

	it("offers locale only when localization is configured", () => {
		const withLocales = schemaOf(
			scopeFor(options, FULL_KEY, config),
			"patchDocument",
		);

		expect(withLocales.properties["locale"]).toMatchObject({
			enum: ["en", "de"],
		});
		expect(withLocales.required).toContain("locale");

		const without = schemaOf(
			scopeFor(options, FULL_KEY, { ...config, localization: false }),
			"patchDocument",
		);

		expect(without.properties).not.toHaveProperty("locale");
	});

	it("publishes the configured caps", () => {
		const find = schemaOf(scopeFor(options, FULL_KEY, config), "findDocuments");

		expect(find.properties["limit"]).toMatchObject({ maximum: 25 });
		expect(find.properties["depth"]).toMatchObject({ maximum: 1 });
	});

	it("rejects unknown arguments on every builtin tool", () => {
		const env = scopeFor(options, FULL_KEY, config);

		for (const tool of BUILTIN_TOOLS) {
			expect(schemaOf(env, tool.name).additionalProperties).toBe(false);
		}
	});

	it("keeps the whole builtin surface small", () => {
		const env = scopeFor(options, FULL_KEY, config);
		const bytes = BUILTIN_TOOLS.reduce(
			(sum, tool) =>
				sum +
				JSON.stringify({
					name: tool.name,
					description: tool.description,
					inputSchema: schemaOf(env, tool.name),
				}).length,
			0,
		);

		expect(bytes).toBeLessThan(16_000);
	});
});

describe("builtin tool shapes with globals", () => {
	const GLOBAL_KEY = { globals: { siteSettings: { read: true, write: true } } };
	const MIXED_KEY = {
		collections: { pages: { read: true, write: true } },
		globals: { siteSettings: { read: true, write: true } },
	};

	const mixed = () => scopeFor(withGlobals, MIXED_KEY, config);
	const globalsOnly = () => scopeFor(withGlobals, GLOBAL_KEY, config);

	it("leaves the schema untouched for a key that reaches no global", () => {
		const env = scopeFor(withGlobals, FULL_KEY, config);

		for (const name of ["describeSchema", "getDocument", "patchDocument"]) {
			expect(schemaOf(env, name).properties).not.toHaveProperty("global");
			expect(schemaOf(env, name).required).toContain("collection");
		}

		for (const name of ["getDocument", "patchDocument"]) {
			expect(schemaOf(env, name).required).toContain("id");
		}
	});

	it("drops collection and id for a key that reaches only globals", () => {
		const env = globalsOnly();

		for (const name of ["describeSchema", "getDocument", "patchDocument"]) {
			const schema = schemaOf(env, name);

			expect(schema.properties).not.toHaveProperty("collection");
			expect(schema.properties).not.toHaveProperty("id");
			expect(schema.required).toContain("global");
		}
	});

	it("does not enable the collection-only tools for a globals-only key", () => {
		const enabled = BUILTIN_TOOLS.filter((tool) =>
			isToolEnabled(tool, globalsOnly()),
		).map((tool) => tool.name);

		expect(enabled).toEqual([
			"listCapabilities",
			"describeSchema",
			"getDocument",
			"findVersions",
			"patchDocument",
			"validateDocument",
		]);
	});

	it("makes both targets optional only in the mixed case", () => {
		const schema = schemaOf(mixed(), "getDocument");

		expect(schema.properties["collection"]).toMatchObject({ enum: ["pages"] });
		expect(schema.properties["global"]).toMatchObject({
			enum: ["site-settings"],
		});
		expect(schema.required ?? []).not.toContain("collection");
		expect(schema.required ?? []).not.toContain("global");
		expect(schema.required ?? []).not.toContain("id");
	});

	it("still rejects unknown arguments in the mixed case", () => {
		for (const tool of BUILTIN_TOOLS) {
			expect(schemaOf(mixed(), tool.name).additionalProperties).toBe(false);
		}
	});

	it("keeps global off the collection-only tools", () => {
		for (const name of ["findDocuments", "createDocument"]) {
			expect(schemaOf(mixed(), name).properties).not.toHaveProperty("global");
		}
	});
});

describe("server info", () => {
	const websiteUrlOf = (diagnostics: boolean): string | undefined => {
		const opts = { ...options, diagnostics };
		const server = createMcpServer(scopeFor(opts, FULL_KEY, config), opts);

		// The SDK keeps no public accessor for its own server info.
		return (
			server.server as unknown as { _serverInfo: { websiteUrl?: string } }
		)._serverInfo.websiteUrl;
	};

	it("links the repository when diagnostics are on", () => {
		expect(websiteUrlOf(true)).toMatch(/payloadcms-commons/);
	});

	it("leaves the link out when diagnostics are off", () => {
		expect(websiteUrlOf(false)).toBeUndefined();
	});
});

describe("custom tool hooks", () => {
	const toolWith = (overrides: Partial<McpxAnyTool>): McpxAnyTool => ({
		name: "echo",
		description: "",
		handler: () => ({ content: [] }),
		...overrides,
	});

	it("awaits each distinct prepare once and logs one that throws", async () => {
		const prepared: string[] = [];
		const errors: unknown[] = [];
		const shared = (): Promise<void> => {
			prepared.push("shared");

			return Promise.resolve();
		};

		const opts = {
			...options,
			tools: [
				toolWith({ name: "a", prepare: shared }),
				toolWith({ name: "b", prepare: shared }),
				toolWith({
					name: "c",
					prepare: () => Promise.reject(new Error("down")),
				}),
			],
		};
		const env = scopeFor(opts, FULL_KEY, config);
		const req = {
			payload: { logger: { error: (entry: unknown) => errors.push(entry) } },
		} as unknown as PayloadRequest;

		await prepareTools({ ...env, req }, opts);

		expect(prepared).toEqual(["shared"]);
		expect(errors).toHaveLength(1);
	});

	it("builds annotations per request when they are a function", async () => {
		const opts = {
			...options,
			tools: [
				toolWith({
					annotations: (env) => ({
						readOnlyHint: env.collections.writable.length === 0,
					}),
				}),
			],
		};
		const annotationsFor = async (key: unknown) => {
			const client = new Client({ name: "test", version: "0" });
			const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();

			await createMcpServer(scopeFor(opts, key, config), opts).connect(
				serverSide,
			);
			await client.connect(clientSide);

			const { tools } = await client.listTools();

			return tools.find((tool) => tool.name === "echo")?.annotations;
		};

		expect(await annotationsFor(FULL_KEY)).toEqual({ readOnlyHint: false });
		expect(
			await annotationsFor({ ...READ_ONLY_KEY, tools: { echo: true } }),
		).toEqual({ readOnlyHint: true });
	});
});

describe("handler context", () => {
	const capture = async () => {
		let ctx: Record<string, unknown> = {};
		const req = { user: { id: 1 } } as unknown as PayloadRequest;
		const tool = {
			name: "probe",
			description: "probe",
			handler: (c: unknown) => {
				ctx = c as Record<string, unknown>;

				return { content: [] };
			},
		} as unknown as McpxAnyTool;
		const env: unknown = {};
		const extra: unknown = {};
		await runTool(tool, {}, env as McpxToolEnv, req, extra as never);

		return ctx;
	};

	it("throws a fix-it error when a handler reads the renamed scope", async () => {
		const ctx = await capture();

		expect(() => ctx["scope"]).toThrow(
			"[payloadcms-mcpx] The handler argument scope was renamed to env.",
		);
	});

	it("keeps the renamed scope out of spreads and JSON", async () => {
		const ctx = await capture();

		expect(() => ({ ...ctx })).not.toThrow();
		expect(() => JSON.stringify(ctx)).not.toThrow();
	});
});
