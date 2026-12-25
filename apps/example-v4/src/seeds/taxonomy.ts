import { defineDummySeed, doc } from "@abinnovision/payloadcms-dummy";

/** The editor account, so `/admin` can be signed into after a fresh seed. */
export const usersSeed = defineDummySeed({
	id: "users",
	entries: () => [
		doc("users", {
			email: "editor@example.com",
			password: "password",
		}),
	],
});

export const tagsSeed = defineDummySeed({
	id: "tags",
	entries: () => [doc("tags", { name: "Release notes" })],
});

/** Sections group articles, which is what makes `/:section/:slug` resolve. */
export const sectionsSeed = defineDummySeed({
	id: "sections",
	entries: () => [doc("sections", { title: "Journal", slug: "journal" })],
});
