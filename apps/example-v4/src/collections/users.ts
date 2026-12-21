import type { CollectionConfig } from "payload";

export const users: CollectionConfig = {
	slug: "users",
	// Lets a user create a Payload API key for a headless MCP client.
	auth: { useAPIKey: true },
	admin: { useAsTitle: "email" },
	fields: [],
	// Payload 4 versions every collection by default; auth collections opt out.
	versions: false,
};
