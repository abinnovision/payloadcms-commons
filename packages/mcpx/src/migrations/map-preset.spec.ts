import { describe, expect, it } from "vitest";

import { mapPreset } from "./map-preset.js";

import type { NormalizedOptions } from "../options.js";

const options = {
	collections: [
		{
			slug: "pages",
			read: true,
			write: true,
			publish: true,
			delete: true,
			fieldName: "pages",
		},
		{
			slug: "my-tags",
			read: true,
			write: false,
			publish: false,
			delete: false,
			fieldName: "myTags",
		},
	],
	globals: [
		{
			slug: "banner",
			read: true,
			write: true,
			publish: false,
			delete: false,
			fieldName: "banner",
		},
	],
	tools: [{ name: "echo" }],
	presets: {},
} as unknown as NormalizedOptions;

const READS = [
	"collections.pages.read",
	"collections.my-tags.read",
	"globals.banner.read",
];

describe("mapPreset", () => {
	it("maps an empty key to read and reports every read as widened", () => {
		expect(mapPreset(options, undefined)).toEqual({
			preset: "read",
			widened: READS,
			narrowed: [],
		});
	});

	it("maps a key reading everything to read without changes", () => {
		expect(
			mapPreset(options, {
				collections: { pages: { read: true }, myTags: { read: true } },
				globals: { banner: { read: true } },
			}),
		).toEqual({ preset: "read", widened: [], narrowed: [] });
	});

	it("maps a partial write to write and reports what it adds", () => {
		expect(
			mapPreset(options, {
				collections: { pages: { read: true, write: true } },
			}),
		).toEqual({
			preset: "write",
			widened: [
				"collections.pages.publish",
				"collections.my-tags.read",
				"globals.banner.read",
				"globals.banner.write",
			],
			narrowed: [],
		});
	});

	it("maps a delete to everything", () => {
		const mapped = mapPreset(options, {
			collections: { pages: { read: true, delete: true } },
		});

		expect(mapped.preset).toBe("everything");
		expect(mapped.widened).toContain("tools.echo");
		expect(mapped.widened).not.toContain("collections.pages.delete");
	});

	it("maps a tool to everything", () => {
		const mapped = mapPreset(options, { tools: { echo: true } });

		expect(mapped.preset).toBe("everything");
		expect(mapped.widened).toContain("collections.pages.delete");
		expect(mapped.widened).not.toContain("tools.echo");
	});

	it("narrows an unattended delete, which no preset carries", () => {
		expect(
			mapPreset(options, {
				collections: {
					pages: { read: true, delete: true, deleteUnattended: true },
				},
			}).narrowed,
		).toEqual(["collections.pages.deleteUnattended"]);
	});

	it("reads ticks the config no longer exposes as unticked", () => {
		expect(
			mapPreset(options, {
				collections: {
					myTags: { read: true, write: true, delete: true },
					gone: { read: true, delete: true },
				},
				tools: { removed: true },
			}).preset,
		).toBe("read");
	});
});
