// Holds only type assertions on mcpx against this app's generated types; nothing imports it.
import { defineMcpxTool, slugEnum } from "@abinnovision/payloadcms-mcpx";

import type {
	McpxAllow,
	McpxPluginOptions,
} from "@abinnovision/payloadcms-mcpx";
import type { CollectionSlug } from "payload";

export const exposed: McpxPluginOptions = { collections: { posts: true } };

// @ts-expect-error An auth collection cannot be exposed.
export const auth: McpxPluginOptions = { collections: { users: true } };

export const internal: McpxPluginOptions = {
	// @ts-expect-error A Payload internal collection cannot be exposed.
	collections: { "payload-preferences": true },
};

export const connections: McpxPluginOptions = {
	// @ts-expect-error The connection collection cannot be exposed.
	collections: { "mcpx-connections": true },
};

// @ts-expect-error Not a collection of this app.
export const allow: McpxAllow = { collections: ["nope"] };

export const tool = defineMcpxTool({
	name: "echoCollection",
	description: "Echoes a collection the request may read.",
	access: () => true,
	inputSchema: (env) => ({ collection: slugEnum(env.collections.readable) }),
	handler: ({ args }) => {
		const slug: CollectionSlug = args.collection;

		return { content: [{ type: "text", text: slug }] };
	},
});
