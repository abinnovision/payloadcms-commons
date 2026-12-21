import { colophonPlugin } from "@abinnovision/payloadcms-colophon/config";
import { fluePlugin, flueQueues } from "@abinnovision/payloadcms-flue";
import { mcpxPlugin } from "@abinnovision/payloadcms-mcpx";
import { montagePlugin } from "@abinnovision/payloadcms-montage/config";
import { quickFiltersPlugin } from "@abinnovision/payloadcms-quickfilters";
import { wayfinderPlugin } from "@abinnovision/payloadcms-wayfinder/config";
import { sqliteAdapter } from "@payloadcms/db-sqlite";
import { lexicalEditor } from "@payloadcms/richtext-lexical";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildConfig } from "payload";

import { fluePluginOptions, reviewPublishedArticle } from "./agents";
import { oidc } from "./auth/oidc";
import { callToActionBlock } from "./blocks/call-to-action";
import { calloutBlock } from "./blocks/callout";
import { heroBlock } from "./blocks/hero";
import { recentPostsBlock } from "./blocks/recent-posts";
import { richTextBlock } from "./blocks/rich-text";
import { articles } from "./collections/articles";
import { chatUploads } from "./collections/chat-uploads";
import { documents } from "./collections/documents";
import { media } from "./collections/media";
import { pages } from "./collections/pages";
import { posts } from "./collections/posts";
import { sections } from "./collections/sections";
import { tags } from "./collections/tags";
import { users } from "./collections/users";
import { siteSettings } from "./globals/site-settings";
import { linkTargets } from "./links";

const dirname = path.dirname(fileURLToPath(import.meta.url));

const databaseURI = process.env.DATABASE_URI ?? "file:./.data/example-v4.db";

/*
 * libsql opens a file but does not create the directory holding it, and the
 * default lives in one that is gitignored. Without this a fresh clone fails to
 * connect before it ever reaches the admin panel.
 */
if (databaseURI.startsWith("file:")) {
	mkdirSync(path.dirname(databaseURI.slice("file:".length)), {
		recursive: true,
	});
}

export default buildConfig({
	// Required. JWT signing and Payload API keys derive from it.
	secret: process.env.PAYLOAD_SECRET ?? "",
	// The base URL mcpx uses for OAuth and upload links.
	serverURL: process.env.PAYLOAD_URL ?? "http://localhost:3001",
	db: sqliteAdapter({ client: { url: databaseURI } }),
	editor: lexicalEditor(),
	admin: { user: users.slug },
	localization: { locales: ["en", "de"], defaultLocale: "en" },
	collections: [
		users,
		pages,
		{
			...articles,
			hooks: {
				...articles.hooks,
				afterChange: [
					...(articles.hooks?.afterChange ?? []),
					reviewPublishedArticle,
				],
			},
		},
		sections,
		posts,
		tags,
		media,
		documents,
		chatUploads,
	],
	globals: [siteSettings],
	/*
	 * Runs the flue jobs inside this server. The admin and API requests start
	 * Payload with its crons on.
	 */
	jobs: {
		autoRun: flueQueues(fluePluginOptions).map((queue) => ({
			queue,
			cron: "* * * * *",
		})),
	},
	plugins: [
		/*
		 * Only appends to `config.blocks`. The section wrapper is deliberately
		 * absent: it is instantiated per host on `pages.layout` and
		 * `articles.layout` instead, so it never reaches `config.blocks`.
		 */
		montagePlugin({
			blocks: [
				heroBlock,
				richTextBlock,
				recentPostsBlock,
				callToActionBlock,
				calloutBlock,
			],
		}),
		/*
		 * No `localized`: it is derived from the `localization` block above,
		 * which is the same fact the read side derives it from, so the two
		 * cannot fall out of step.
		 *
		 * The checked list is the one the link fields already offer, so a
		 * collection cannot become linkable without also being checked for the
		 * `defaultPopulate` that makes its links resolve.
		 */
		wayfinderPlugin({ checkDefaultPopulateOn: linkTargets.relationTo }),
		/*
		 * Everything is allowed, so every capability can be tried from a connection,
		 * including `deleteDocument`, which moves to the trash where the
		 * collection enables it.
		 */
		mcpxPlugin({
			actions: true,
			collections: {
				pages: { access: { delete: true } },
				articles: { access: { delete: true } },
				posts: { access: { delete: true } },
				sections: { access: { delete: true } },
				tags: { access: { delete: true } },
				media: { access: { delete: true } },
				documents: { access: { delete: true } },
				// Readable by the editor agent, which flue narrows to the current thread.
				"chat-uploads": {},
			},
			globals: { "site-settings": true },
			limits: { maxLimit: 25, maxDepth: 1 },
		}),
		/*
		 * Default rows, so the group only appears once `APP_VERSION` and
		 * friends are exported. Starting `yarn dev` without them is the
		 * "nothing configured, nothing rendered" case.
		 */
		colophonPlugin(),
		quickFiltersPlugin(),
		...oidc(),
		// Chat in the admin (Ctrl/Cmd+J) with the agents of apps/example-v4-agents.
		fluePlugin(fluePluginOptions),
	],
	graphQL: { disable: true },
	typescript: { outputFile: path.resolve(dirname, "payload-types.ts") },
});
