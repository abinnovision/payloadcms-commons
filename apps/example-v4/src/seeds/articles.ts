import {
	defineDummySeed,
	doc,
	localized,
	ref,
} from "@abinnovision/payloadcms-dummy";

/**
 * Addressed through its section, so its pattern takes two parameters.
 */
export const articlesSeed = defineDummySeed({
	id: "articles",
	entries: () => [
		doc(
			"articles",
			localized((t) => ({
				title: t({ en: "Hello world", de: "Hallo Welt" }),
				slug: "hello-world",
				section: ref("sections", "journal"),
				layout: [
					{
						blockType: "section-wrapper",
						identifier: "article",
						modules: [
							{
								blockType: "hero-module",
								title: "Hello world",
								subtitle: "An article, addressed through its section.",
							},
						],
					},
				],
			})),
		),
	],
});
