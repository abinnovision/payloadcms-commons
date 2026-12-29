import { describe, expect, it } from "vitest";

import {
	liveWriteSentence,
	patchOnlySlugs,
	slugEnum,
	slugsFor,
} from "./shared.js";
import { entity, scopeFor } from "../../test/builders/env.js";

/**
 * Writes without drafts, so nothing is left to publish.
 */
const LIVE_ONLY = { liveWrite: true, hasDrafts: false } as const;

describe("liveWriteSentence", () => {
	it("promises drafts when no write of the key goes live", () => {
		const sentence = liveWriteSentence(
			scopeFor({ collections: [entity("pages", { publish: true })] }, [
				"publish",
			]),
			"write",
		);

		expect(sentence).toBe("Every write is saved as a draft.");
	});

	it("names the slugs whose writes go live because they have no drafts", () => {
		const env = scopeFor(
			{
				collections: [entity("pages"), entity("tags", LIVE_ONLY)],
				globals: [entity("banner", LIVE_ONLY)],
			},
			["write"],
		);

		expect(liveWriteSentence(env, "write")).toContain(
			"Writes to tags, banner go live immediately.",
		);
		expect(liveWriteSentence(env, "write")).not.toContain("pages");
		expect(liveWriteSentence(env, "create")).toContain(
			"Writes to tags go live immediately.",
		);
	});
});

describe("slugsFor and patchOnlySlugs", () => {
	const env = scopeFor(
		{
			collections: [
				entity("pages"),
				entity("media", { isUpload: true }),
				entity("tags", {
					write: false,
					hasDrafts: false,
					access: { ...entity("tags").access, create: false, update: false },
				}),
				entity("notes", { write: false }),
			],
			globals: [entity("banner")],
		},
		["write"],
	);

	it("leaves upload collections and every global out of create", () => {
		expect(slugsFor(env, "create")).toEqual({
			collections: ["pages", "notes"],
			globals: [],
		});
	});

	it("names the writable slugs whose files MCP does not accept", () => {
		expect(patchOnlySlugs(env)).toEqual(["media"]);
	});
});

describe("slugEnum", () => {
	it("accepts only the listed slugs", () => {
		expect(slugEnum(["a"]).parse("a")).toBe("a");
		expect(slugEnum(["a"]).safeParse("b").success).toBe(false);
	});

	it("rejects every value for an empty list", () => {
		expect(slugEnum([]).safeParse("a").success).toBe(false);
	});
});
