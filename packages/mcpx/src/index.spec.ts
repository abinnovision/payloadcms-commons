import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it } from "vitest";

import * as changes from "./changes/index.js";
import * as entry from "./index.js";
import * as local from "./local.js";

import type {
	McpxAllow,
	McpxAnyTool,
	McpxCollectionOptions,
	McpxDocumentId,
	McpxEntityCapabilities,
	McpxExposedEntity,
	McpxGlobalOptions,
	McpxPluginOptions,
	McpxRegisteredScopes,
	McpxRequestContext,
	McpxScope,
	McpxToolSlugs,
	McpxStrategyAuth,
	McpxTool,
	McpxToolExtra,
	McpxToolEnv,
} from "./index.js";

describe('the "." entrypoint', () => {
	it("exports exactly the documented runtime names", () => {
		expect(Object.keys(entry).sort()).toEqual([
			"MCPX_CONNECTIONS_SLUG",
			"defineMcpxTool",
			"errorResult",
			"hasScope",
			"isMcpxRequest",
			"jsonResult",
			"mcpxExposureOf",
			"mcpxPlugin",
			"mcpxReadRequest",
			"mcpxUserCollection",
			"strategyAuthOf",
			"withMcpxAuth",
		]);
	});

	/*
	 * Types erase at runtime, so only the compiler can notice one going
	 * missing. Each is referenced so that removing or renaming it fails
	 * typecheck.
	 */
	it("keeps the documented type names exported", () => {
		expectTypeOf<McpxAllow>().not.toBeAny();
		expectTypeOf<McpxAnyTool>().not.toBeAny();
		expectTypeOf<McpxCollectionOptions>().not.toBeAny();
		expectTypeOf<McpxEntityCapabilities>().not.toBeAny();
		expectTypeOf<McpxDocumentId>().toEqualTypeOf<number | string>();
		expectTypeOf<McpxExposedEntity>().not.toBeAny();
		expectTypeOf<McpxGlobalOptions>().not.toBeAny();
		expectTypeOf<McpxPluginOptions>().not.toBeAny();
		expectTypeOf<McpxRegisteredScopes>().not.toBeAny();
		expectTypeOf<McpxRequestContext>().not.toBeAny();
		expectTypeOf<McpxScope>().toEqualTypeOf<string>();
		expectTypeOf<McpxToolSlugs>().not.toBeAny();
		expectTypeOf<McpxStrategyAuth>().not.toBeAny();
		expectTypeOf<McpxTool>().not.toBeAny();
		expectTypeOf<McpxToolExtra>().not.toBeAny();
		expectTypeOf<McpxToolEnv>().not.toBeAny();
	});
});

describe('the "./local" entrypoint', () => {
	it("exports exactly the documented runtime names", () => {
		expect(Object.keys(local).sort()).toEqual(["createMcpxClient"]);
	});
});

describe('the "./changes" entrypoint', () => {
	it("exports exactly the documented runtime names", () => {
		expect(Object.keys(changes).sort()).toEqual([
			"CHANGE_SET_SCHEMA",
			"applyChangeSet",
			"describeChangeSet",
			"proposeChangeSet",
		]);
	});
});

describe("package exports", () => {
	it("lists only the root, admin, changes, local and upstream entrypoints", () => {
		const { exports } = JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		) as { exports: Record<string, unknown> };

		expect(Object.keys(exports)).toEqual([
			".",
			"./admin",
			"./changes",
			"./local",
			"./upstream",
		]);
	});
});
