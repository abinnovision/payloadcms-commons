import type { McpxActionMeta } from "@abinnovision/payloadcms-mcpx";
import type { CollectionConfig } from "payload";

export const posts: CollectionConfig = {
	slug: "posts",
	trash: true,
	admin: { useAsTitle: "title" },
	custom: {
		quickFilters: [
			{
				key: "drafts",
				label: "Drafts",
				where: { _status: { equals: "draft" } },
				default: true,
			},
			{
				key: "published",
				label: "Published",
				where: { _status: { equals: "published" } },
			},
			{
				key: "by-status",
				label: "By status",
				where: {},
				groupBy: "_status",
			},
			{
				key: "with-image",
				label: "With image",
				where: { image: { exists: true } },
			},
			{
				key: "recent",
				label: "Last 7 days",
				// Rounded to the start of the day so the URL form stays stable across reloads.
				where: () => {
					const since = new Date();
					since.setHours(0, 0, 0, 0);
					since.setDate(since.getDate() - 6);

					return { createdAt: { greater_than_equal: since.toISOString() } };
				},
			},
		],
	},
	versions: { drafts: true },
	fields: [
		{ name: "title", type: "text", required: true, localized: true },
		{ name: "excerpt", type: "text", localized: true },
		{ name: "content", type: "richText", localized: true },
		{ name: "image", type: "upload", relationTo: "media" },
		{ name: "tags", type: "relationship", relationTo: "tags", hasMany: true },
	],
	endpoints: [
		{
			path: "/:id/word-count",
			method: "get",
			handler: async (req) => {
				const post = await req.payload.findByID({
					collection: "posts",
					id: req.routeParams?.["id"] as string,
					req,
					overrideAccess: false,
				});
				const words = (post.excerpt ?? "").split(/\s+/).filter(Boolean).length;

				return Response.json({ words });
			},
			custom: {
				mcpx: {
					name: "wordCount",
					description: "Count the words in the excerpt of a post.",
					requires: "read",
				} satisfies McpxActionMeta,
			},
		},
	],
};
