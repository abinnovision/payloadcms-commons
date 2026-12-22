import { describe, expect, it } from "vitest";

import { marksSaves, openLedger } from "./ledger.js";
import { buildFixtureConfig } from "../test/fixtures/config.js";

import type {
	CollectionConfig,
	Field,
	Payload,
	SanitizedGlobalConfig,
} from "payload";

/* A field of each kind that the config of a row may consist of. */
const text: Field = { name: "title", type: "text" };
const localized: Field = { name: "title", type: "text", localized: true };
const rows: Field = { name: "rows", type: "array", fields: [text] };
const link = { name: "link", type: "relationship" } as const;

describe("marksSaves", () => {
	it.each<{ of: string; fields: Field[]; expected: boolean }>([
		{ of: "a plain field", fields: [rows, text], expected: true },
		{
			of: "a relationship to one collection",
			fields: [{ ...link, relationTo: "tags" }],
			expected: true,
		},
		{
			of: "a plain field in a group in a tab",
			fields: [
				{
					type: "tabs",
					tabs: [
						{
							name: "tab",
							fields: [{ name: "group", type: "group", fields: [text] }],
						},
					],
				},
			],
			expected: true,
		},
		{ of: "rows only", fields: [rows], expected: false },
		{ of: "a localized field only", fields: [localized], expected: false },
		{
			of: "a field in a localized group only",
			fields: [
				{ name: "group", type: "group", localized: true, fields: [text] },
			],
			expected: false,
		},
		{
			of: "a virtual field only",
			fields: [{ name: "title", type: "text", virtual: true }],
			expected: false,
		},
		{
			of: "a hidden field only",
			fields: [{ name: "title", type: "text", hidden: true }],
			expected: false,
		},
		{
			of: "a field whose hook may empty it only",
			fields: [
				{
					name: "title",
					type: "text",
					hooks: { beforeChange: [() => undefined] },
				},
			],
			expected: false,
		},
		{
			of: "a hasMany field only",
			fields: [{ name: "title", type: "text", hasMany: true }],
			expected: false,
		},
		{
			of: "a polymorphic relationship only",
			fields: [{ ...link, relationTo: ["pages", "tags"] }],
			expected: false,
		},
	])("answers $expected for a config with $of", async (args) => {
		const { fields, expected } = args;
		const probe: CollectionConfig = { slug: "probe", versions: false, fields };
		const { collections } = await buildFixtureConfig({ collections: [probe] });

		expect(marksSaves(collections.find((it) => it.slug === "probe")!)).toBe(
			expected,
		);
	});

	it("answers true with drafts, whatever the fields", async () => {
		const { globals } = await buildFixtureConfig({
			globals: [{ slug: "probe", versions: { drafts: true }, fields: [rows] }],
		});

		expect(marksSaves(globals.find((it) => it.slug === "probe")!)).toBe(true);
	});

	it("answers false with a status per locale and no plain field", () => {
		const config = {
			versions: { drafts: { localizeStatus: true } },
			flattenedFields: [],
		} as unknown as SanitizedGlobalConfig;

		expect(marksSaves(config)).toBe(false);
	});
});

describe("openLedger", () => {
	/* MongoDB stores an undefined value as null. */
	it("reads a global's record back from a store that keeps undefined as null", async () => {
		const store = new Map<string, unknown>();
		const payload = {
			config: await buildFixtureConfig(),
			findGlobal: () => Promise.resolve({}),
			kv: {
				keys: () => Promise.resolve([...store.keys()]),
				get: (key: string) => Promise.resolve(store.get(key)),
				set: (key: string, value: object) => {
					store.set(
						key,
						Object.fromEntries(
							Object.entries(value).map(([name, it]) => [name, it ?? null]),
						),
					);

					return Promise.resolve();
				},
			},
		} as unknown as Payload;
		const record = { slug: "banner", key: "banner", input: "0" };

		await (
			await openLedger(payload, false)
		).save({ ...record, id: undefined, pending: undefined });

		const reopened = await openLedger(payload, false);

		expect(reopened.get("banner", "banner")).toStrictEqual(record);
	});
});
