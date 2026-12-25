import {
	defineDummySeed,
	global,
	localized,
} from "@abinnovision/payloadcms-dummy";

export const siteSettingsSeed = defineDummySeed({
	id: "site-settings",
	entries: () => [
		global("site-settings", {
			title: "payloadcms-commons example (Payload v4)",
		}),
	],
});

/**
 * The mapping is what makes everything else reachable, so it is written last.
 *
 * `path` is localized on a shared row, so the German write has to land on the
 * same rows as the English one. The writer grafts the stored row ids for that.
 *
 * The German patterns carry no `/de` prefix. That belongs to the app's
 * `formatHref`, not to a pattern: see `src/locales.ts`.
 */
export const mappingSeed = defineDummySeed({
	id: "collections-mapping",
	entries: () => [
		global(
			"collections-mapping",
			localized((t) => ({
				collections: [
					{ collectionName: "pages", path: "/*slug" },
					{
						collectionName: "sections",
						path: t({ en: "/topic/:slug", de: "/thema/:slug" }),
					},
					{ collectionName: "articles", path: "/:section/:slug" },
				],
			})),
		),
	],
});
