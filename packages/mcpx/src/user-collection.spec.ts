import { describe, expect, it } from "vitest";

import { mcpxUserCollection } from "./user-collection.js";

import type { Config } from "payload";

const config = (overrides: Partial<Config>): Config => {
	const raw: unknown = { collections: [], ...overrides };

	return raw as Config;
};

describe("mcpxUserCollection", () => {
	it("is admin.user where set", () => {
		expect(
			mcpxUserCollection(
				config({
					admin: { user: "admins" },
					collections: [{ slug: "users", auth: true, fields: [] }],
				}),
			),
		).toBe("admins");
	});

	it("is the first auth collection otherwise", () => {
		expect(
			mcpxUserCollection(
				config({
					collections: [
						{ slug: "pages", fields: [] },
						{ slug: "members", auth: true, fields: [] },
						{ slug: "users", auth: true, fields: [] },
					],
				}),
			),
		).toBe("members");
	});

	it("refuses a config without admin.user and without an auth collection", () => {
		expect(() =>
			mcpxUserCollection(
				config({ collections: [{ slug: "pages", fields: [] }] }),
			),
		).toThrow("mcpx needs an auth collection; add one or set admin.user");
	});
});
