import { payloadMajor } from "@internal/test-utils/payload-major";
import {
	BlocksFeature,
	HeadingFeature,
	LinkFeature,
	ParagraphFeature,
	lexicalEditor,
} from "@payloadcms/richtext-lexical";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	badgeBlock,
	blocksField,
	ctaBlock,
	richTextBlock,
	sectionWrapperBlock,
} from "./blocks.js";

import type { CollectionConfig } from "payload";

/**
 * Editor carrying every kind of node sub-schema: blocks by slug, inline blocks
 * by slug, and a link whose fields were extended beyond the defaults.
 */
const postContentEditor = lexicalEditor({
	features: ({ defaultFeatures }) => [
		...defaultFeatures.filter((feature) => feature.key !== "link"),
		BlocksFeature({ blocks: ["callout"], inlineBlocks: [badgeBlock] }),
		LinkFeature({
			fields: ({ defaultFields }) => [
				...defaultFields,
				{ name: "rel", type: "select", options: ["nofollow", "sponsored"] },
			],
		}),
	],
});

export const users: CollectionConfig = {
	slug: "users",
	auth: { useAPIKey: true },
	fields: [],
};

/**
 * A second auth collection, whose users are not admin users.
 */
export const customers: CollectionConfig = {
	slug: "customers",
	auth: true,
	fields: [],
};

export const pages: CollectionConfig = {
	slug: "pages",
	admin: { description: "Marketing pages rendered on the public site." },
	versions: { drafts: true },
	fields: [
		{
			type: "tabs",
			tabs: [
				{
					label: "General",
					fields: [
						{
							name: "title",
							type: "text",
							required: true,
							localized: true,
							admin: {
								description: { en: "Page title", de: "Seitentitel" },
							},
						},
						{
							name: "slug",
							type: "text",
							required: true,
							admin: { description: "URL segment of the page, lowercase." },
						},
					],
				},
				{
					name: "layout",
					fields: [
						{
							name: "color",
							type: "select",
							options: ["light", "dark"],
						},
						{
							name: "sections",
							type: "blocks",
							required: true,
							...blocksField([sectionWrapperBlock, richTextBlock]),
						},
					],
				},
			],
		},
		{
			name: "meta",
			type: "group",
			admin: { description: "Search engine metadata." },
			fields: [
				{
					name: "title",
					type: "text",
					admin: { description: () => "resolved in the admin UI only" },
				},
			],
		},
	],
};

export const posts: CollectionConfig = {
	slug: "posts",
	versions: { drafts: true },
	fields: [
		{ name: "title", type: "text", required: true, maxLength: 120 },
		{
			name: "content",
			type: "richText",
			localized: true,
			editor: postContentEditor,
		},
		{
			name: "summary",
			type: "richText",
			editor: lexicalEditor({
				features: [
					ParagraphFeature(),
					HeadingFeature({ enabledHeadingSizes: ["h4"] }),
				],
			}),
		},
		{
			name: "tags",
			type: "relationship",
			relationTo: "tags",
			hasMany: true,
		},
		/*
		 * Read-only container: every field beneath it inherits the flag, which
		 * gives each patch operation a scalar, a list element, a block and a
		 * rich text field it must refuse.
		 */
		{
			name: "locked",
			type: "group",
			admin: { readOnly: true },
			fields: [
				{ name: "note", type: "text" },
				{
					name: "entries",
					type: "array",
					fields: [{ name: "label", type: "text" }],
				},
				{ name: "sections", type: "blocks", blocks: [ctaBlock] },
				{ name: "body", type: "richText" },
			],
		},
		{
			name: "items",
			type: "array",
			minRows: 1,
			maxRows: 4,
			admin: { description: "Repeated content rows." },
			fields: [
				{ name: "heading", type: "text", localized: true },
				{
					name: "actions",
					type: "blocks",
					minRows: 1,
					maxRows: 2,
					blocks: [ctaBlock],
				},
			],
		},
	],
};

/**
 * Drafts that Payload validates on save, so an invalid draft never exists and a
 * publish of a saved draft cannot fail validation.
 */
export const notes: CollectionConfig = {
	slug: "notes",
	admin: { preview: (doc) => `/preview/notes/${String(doc["id"])}` },
	versions: { drafts: { validate: true } },
	fields: [{ name: "title", type: "text", required: true }],
};

/**
 * Versions without drafts: every save is live and still leaves a version. Read
 * access hides one document while `readVersions` stays open, so a version read
 * has to check the document itself.
 */
export const snippets: CollectionConfig = {
	slug: "snippets",
	versions: true,
	access: {
		read: () => ({ body: { not_equals: "Hidden" } }),
		readVersions: () => true,
	},
	fields: [{ name: "body", type: "text" }],
};

export const tags: CollectionConfig = {
	slug: "tags",
	versions: false,
	fields: [{ name: "name", type: "text", required: true }],
};

/**
 * Where `media` stores its files: a temp dir, so an integration test that
 * stores a file leaves nothing behind in the repo.
 */
export const MEDIA_DIR = join(
	tmpdir(),
	`mcpx-fixture-media-v${String(payloadMajor())}`,
);

/**
 * Upload collection. Its base fields (filename, url, mimeType, focal point) are
 * what proves an `admin.hidden` field stays off the MCP surface.
 */
export const media: CollectionConfig = {
	slug: "media",
	upload: { staticDir: MEDIA_DIR, mimeTypes: ["image/*"] },
	versions: { drafts: true },
	fields: [
		{ name: "alt", type: "text", required: true, localized: true },
		{ name: "credit", type: "text" },
	],
};
