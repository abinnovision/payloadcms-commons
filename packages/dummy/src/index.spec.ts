import { describe, expect, expectTypeOf, it } from "vitest";

import * as entry from "./index.js";

import type { DummyDocOptions } from "./index.js";

describe('the "." entrypoint', () => {
	it("exports exactly the documented symbols", () => {
		expect(Object.keys(entry).sort()).toEqual([
			"call",
			"defineDummySeed",
			"doc",
			"global",
			"isDummyWrite",
			"localized",
			"polyRef",
			"ref",
			"runDummySeeds",
			"upload",
		]);
	});

	it("exports the type of the options that doc takes", () => {
		expectTypeOf<Parameters<typeof entry.doc>[2]>().toEqualTypeOf<
			DummyDocOptions | undefined
		>();
	});
});
