import { describe, expect, it } from "vitest";

import { validateGrants } from "./grants.js";
import { EDITOR, RESTRICTED } from "../test/fixtures/config.js";

import type { NormalizedFiles } from "./options.js";
import type { FlueAgentConfig } from "./types.js";
import type { mcpxExposureOf } from "@abinnovision/payloadcms-mcpx";

type Exposure = ReturnType<typeof mcpxExposureOf>;
// What mcpx exposes in the fixture config: pages with drafts, posts without.
const EXPOSURE: Exposure = {
	collections: [
		{ slug: "pages", drafts: true },
		{ slug: "posts", drafts: false },
	],
	globals: [],
	tools: [],
	scopes: ["read", "write", "publish", "delete"],
};

describe("validateGrants", () => {
	const validate = (
		agent: FlueAgentConfig,
		files: false | NormalizedFiles = false,
	): string[] => {
		const warnings: string[] = [];

		validateGrants(
			EXPOSURE,
			{ agents: [agent], files },
			{
				warn: (message) => {
					warnings.push(message);
				},
			},
		);

		return warnings;
	};

	const files = (collection: string): NormalizedFiles => ({
		collection,
		maxFilesPerTurn: 10,
		deliver: () => "reference",
	});

	it("accepts an agent taking files of a collection mcpx exposes", () => {
		expect(validate({ ...RESTRICTED, files: true }, files("pages"))).toEqual(
			[],
		);
	});

	it("refuses an agent taking files when mcpx does not expose the collection", () => {
		expect(() =>
			validate({ ...RESTRICTED, files: true }, files("uploads")),
		).toThrow(
			/Agent "restricted" takes files, but mcpx does not expose "uploads"\. Add "uploads": \{ access: \{ update: false \} \} to mcpxPlugin\(\{ collections \}\) so agents with files can read it\./,
		);
	});

	it("refuses an agent taking files without a scope that grants read", () => {
		expect(() =>
			validate(
				{ slug: "filer", files: true, scopes: ["reports"] },
				files("pages"),
			),
		).toThrow(/Agent "filer" takes files, so its scopes need "read"/);
	});

	it("accepts the fixture agents without warnings", () => {
		expect(validate(EDITOR)).toEqual([]);
		expect(validate(RESTRICTED)).toEqual([]);
	});

	it.each([
		[{ scopes: [] }, /needs at least one scope/],
		[{ scopes: ["bogus"] }, /has the scope "bogus", which mcpx does not know/],
		[
			{ scopes: ["read"], allow: { collections: ["notes"] } },
			/allows collections "notes", which mcpx does not expose/,
		],
		[
			{ scopes: ["read"], allow: { globals: ["pages"] } },
			/allows globals "pages", which mcpx does not expose/,
		],
	])("refuses %j", (config, message) => {
		expect(() => validate({ slug: "editor", ...config })).toThrow(message);
	});

	it("warns on delete for an ambient agent", () => {
		expect(
			validate({
				...EDITOR,
				ambient: { cron: "0 * * * *", message: "Tidy up." },
			}),
		).toEqual([expect.stringContaining('Agent "editor" runs ambient')]);
	});
});
