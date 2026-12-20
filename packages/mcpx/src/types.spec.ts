import { describe, expectTypeOf, it } from "vitest";

import type { McpxScope, ScopesOption } from "./scopes.js";
import type {
	McpxAllow,
	McpxExposableSlug,
	McpxPluginOptions,
	McpxToolEnv,
} from "./types.js";

// mcpx has no generated Payload types, so these are the untyped fallbacks.
describe("public types without generated Payload types", () => {
	it("keep slugs as plain strings", () => {
		expectTypeOf<McpxExposableSlug>().toEqualTypeOf<string>();
		expectTypeOf<McpxToolEnv["collections"]["readable"]>().toEqualTypeOf<
			string[]
		>();
		expectTypeOf<McpxAllow["collections"]>().toEqualTypeOf<
			readonly string[] | undefined
		>();
	});

	it("accept any scope name", () => {
		expectTypeOf<string>().toExtend<McpxScope>();
		expectTypeOf<McpxPluginOptions["scopes"]>().toEqualTypeOf<
			Record<string, { label: string }> | undefined
		>();
	});

	it("require every registered scope in the scopes option", () => {
		type Registered = ScopesOption<{ reports: true }>;

		expectTypeOf<{ reports: { label: string } }>().toExtend<Registered>();
		// @ts-expect-error `reports` is registered, so it is required.
		expectTypeOf<Record<never, never>>().toExtend<Registered>();
	});
});
