import {
	defineDummySeed,
	doc,
	localized,
	ref,
} from "@abinnovision/payloadcms-dummy";

/** Read by the recent-posts module's resolver rather than by a route. */
export const postsSeed = defineDummySeed({
	id: "posts",
	entries: () => [
		doc(
			"posts",
			localized((t) => ({
				title: t({ en: "The first post", de: "Der erste Beitrag" }),
				excerpt: t({
					en: "Read by the recent-posts module's resolver.",
					de: "Vom Resolver des recent-posts-Moduls gelesen.",
				}),
				tags: [ref("tags", "Release notes")],
			})),
		),
	],
});
