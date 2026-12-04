import { InvalidConfiguration } from "payload";

import { CONNECTIONS_SLUG } from "../options.js";
import { ensureApiKeyConnection } from "./api-key.js";
import { createMcpxStrategy } from "./strategy.js";

import type { NormalizedOptions } from "../options.js";
import type {
	CollectionAfterChangeHook,
	CollectionBeforeDeleteHook,
	CollectionConfig,
	TypeWithID,
} from "payload";

/**
 * Name of the join field listing a user's connections.
 */
const CONNECTIONS_JOIN_FIELD = "mcpxConnections";

/*
 * Deletes the user's connections, trashed ones included, and their 2.x keys
 * before the user row: on Postgres a required `user` column meets a
 * `set null` foreign key and would make the user delete fail.
 */
const deleteConnections =
	(options: NormalizedOptions): CollectionBeforeDeleteHook =>
	async ({ id, req }) => {
		await req.payload.delete({
			collection: CONNECTIONS_SLUG as never,
			where: { user: { equals: id } },
			trash: true,
			overrideAccess: true,
			depth: 0,
			req,
		});
		await req.payload.delete({
			collection: options.legacyApiKeysSlug as never,
			where: { user: { equals: id } },
			overrideAccess: true,
			depth: 0,
			req,
		});
	};

/*
 * Creates the connection of a Payload API key once the key is saved, so its
 * preset can be raised before the first MCP call. Read through the adapter:
 * the key index is hidden from `doc`.
 */
const createApiKeyConnection: CollectionAfterChangeHook<TypeWithID> = async ({
	collection,
	doc,
	req,
}) => {
	const row = (await req.payload.db.findOne({
		collection: collection.slug,
		where: { id: { equals: doc.id } },
		req,
	})) as null | Record<string, unknown>;

	if (row?.["apiKeyIndex"] && row["enableAPIKey"] !== false) {
		await ensureApiKeyConnection(req, doc.id);
	}

	return doc;
};

/**
 * Adds mcpx to the admin user collection: its auth strategy, a join field
 * listing the user's untrashed connections, the connection of a saved API
 * key, and the cleanup of those connections when the user is deleted. Other
 * collections pass through.
 */
export const withConnections = (
	collections: CollectionConfig[],
	options: NormalizedOptions,
): CollectionConfig[] =>
	collections.map((collection) => {
		if (collection.slug !== options.userCollection) {
			return collection;
		}

		if (
			collection.fields.some(
				(field) => "name" in field && field.name === CONNECTIONS_JOIN_FIELD,
			)
		) {
			throw new InvalidConfiguration(
				`[payloadcms-mcpx] User collection "${collection.slug}" already has a field "${CONNECTIONS_JOIN_FIELD}".`,
			);
		}

		// An auth collection, checked by the options.
		const auth = typeof collection.auth === "object" ? collection.auth : {};

		return {
			...collection,
			auth: {
				...auth,
				strategies: [...(auth.strategies ?? []), createMcpxStrategy(options)],
			},
			hooks: {
				...collection.hooks,
				afterChange: [
					...(collection.hooks?.afterChange ?? []),
					...(auth.useAPIKey ? [createApiKeyConnection] : []),
				],
				beforeDelete: [
					...(collection.hooks?.beforeDelete ?? []),
					deleteConnections(options),
				],
			},
			fields: [
				...collection.fields,
				{
					name: CONNECTIONS_JOIN_FIELD,
					type: "join",
					label: "MCP Connections",
					collection: CONNECTIONS_SLUG as never,
					on: "user",
					// Join queries ignore trash, so trashed rows are filtered here.
					where: { deletedAt: { exists: false } },
					defaultLimit: 5,
					maxDepth: 1,
					admin: {
						allowCreate: false,
						defaultColumns: ["name", "source", "preset", "lastUsedAt"],
					},
				},
			],
		};
	});
