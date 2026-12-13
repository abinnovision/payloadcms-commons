import { CONNECTIONS_SLUG } from "../options.js";
import { isMcpxRequest } from "../request.js";
import { knownScopes, parseScopes, scopeChoices } from "../scopes.js";
import { strategyAuthOf } from "../strategy.js";

import type { NormalizedOptions } from "../options.js";
import type {
	Access,
	CollectionBeforeChangeHook,
	CollectionConfig,
	Field,
	PayloadRequest,
} from "payload";

/**
 * The prefix of a connection's principal, `connection:<id>`. Reserved: a
 * Payload auth strategy may not attach it.
 */
export const CONNECTION_PRINCIPAL = "connection:";

/**
 * Where a connection comes from: an OAuth client or a Payload API key of its
 * user.
 */
const CONNECTION_SOURCES = ["oauth", "apiKey"] as const;

/**
 * Access for fields only the server writes.
 */
const SERVER_ONLY = {
	create: () => false,
	update: () => false,
};

/**
 * The fields only token issue and rotation write.
 */
const TOKEN_FIELDS: readonly string[] = [
	"accessHash",
	"accessExpiresAt",
	"refreshHash",
	"refreshExpiresAt",
	"lastUsedAt",
];

// Strategies that never act as an admin session on connections.
const CREDENTIAL_STRATEGIES = new Set(["api-key", "mcpx"]);

/**
 * Whether `user` is a `userCollection` user signed in as such. A user a
 * Payload auth strategy attached MCP scopes to is not, and neither is a
 * Payload API key or an mcpx token: none of them may edit a connection,
 * decide on its calls or consent to OAuth.
 */
export const isOwnerUser = (
	user: PayloadRequest["user"],
	userCollection: string,
): boolean =>
	Boolean(
		user &&
		user.collection === userCollection &&
		!CREDENTIAL_STRATEGIES.has(String(user["_strategy"])) &&
		strategyAuthOf(user) === undefined,
	);

/**
 * Whether `req` is an owner session ({@link isOwnerUser}) outside the MCP
 * endpoint.
 */
export const isOwnerSession = (
	req: PayloadRequest,
	userCollection: string,
): boolean => isOwnerUser(req.user, userCollection) && !isMcpxRequest(req);

/*
 * An update carries token values only from an earlier read, which a rotation
 * may have outdated. Dropping them on every update, with or without access
 * control, leaves them to token issue and rotation. Trashing or restoring a
 * row then clears them, so a revoked token family cannot come back, and a
 * restored Payload API key row starts at `read` again.
 */
const guardTokenFields: CollectionBeforeChangeHook = ({
	data,
	operation,
	originalDoc,
}) => {
	if (operation !== "update") {
		return data;
	}

	const next = Object.fromEntries(
		Object.entries(data).filter(([name]) => !TOKEN_FIELDS.includes(name)),
	);
	const original = originalDoc as Record<string, unknown> | undefined;
	const wasTrashed = Boolean(original?.["deletedAt"]);
	const trashing = Boolean(next["deletedAt"]) && !wasTrashed;
	const restoring = "deletedAt" in next && !next["deletedAt"] && wasTrashed;

	if (trashing || restoring) {
		for (const name of TOKEN_FIELDS) {
			if (name !== "lastUsedAt") {
				next[name] = null;
			}
		}
	}

	if (restoring && original?.["source"] === "apiKey") {
		next["scopes"] = "read";
	}

	return next;
};

const serverText = (
	name: string,
	admin: Record<string, unknown> = {},
): Field => ({
	name,
	type: "text",
	access: SERVER_ONLY,
	admin: { readOnly: true, ...admin },
});

// Not required: field validation runs after the token hook.
const HIDDEN_TOKEN = { hidden: true, access: SERVER_ONLY } as const;

/**
 * The collection holding MCP connections.
 *
 * Trash invariants, which any raw `payload.db` write must keep too:
 * - `delete` access: trashing (`data.deletedAt` set) is allowed on own rows,
 *   a permanent delete only on own `oauth` rows, so an `apiKey` slot is
 *   never forgotten and never re-created at first use.
 * - The OAuth purge deletes only `source: "oauth"` rows, with `trash: true`.
 * - Token fields are cleared on trash and on restore (`guardTokenFields`).
 * - The user collection's join lists only rows without `deletedAt`.
 *
 * Rows must stay free of arrays, `hasMany` and localized fields: those make
 * the database adapter upsert on update, which could recreate a deleted row.
 */
export const createConnectionsCollection = (
	options: NormalizedOptions,
): CollectionConfig => {
	const { userCollection } = options;
	const known = knownScopes(options);

	const own = (req: PayloadRequest) =>
		isOwnerSession(req, userCollection) && req.user
			? { user: { equals: req.user.id } }
			: false;

	const ownRows: Access = ({ req }) => own(req);

	/*
	 * Payload asks delete access with `data.deletedAt` set for a trash, both on
	 * the update and for the admin's trash button.
	 */
	const deleteAccess: Access = ({ req, data }) => {
		const where = own(req);

		if (!where || (data as { deletedAt?: unknown } | undefined)?.deletedAt) {
			return where;
		}

		return { and: [where, { source: { equals: "oauth" } }] };
	};

	// Payload 4 defaults both on; the v3 config type has no `authorship` key.
	const lifecycle: object = { versions: false, authorship: false };

	return {
		slug: CONNECTIONS_SLUG,
		...lifecycle,
		trash: true,
		labels: { singular: "MCP Connection", plural: "MCP Connections" },
		disableDuplicate: true,
		admin: {
			group: "MCP",
			useAsTitle: "name",
			defaultColumns: ["name", "source", "scopes", "lastUsedAt"],
			description:
				"MCP clients acting as you: OAuth clients and your Payload API key. Each may only do what its scopes and your access allow. Deleting a connection moves it to trash and cuts its MCP access; it does not revoke a Payload API key.",
		},
		access: {
			// Only the server creates connections, past access control.
			create: () => false,
			read: ownRows,
			update: ownRows,
			delete: deleteAccess,
		},
		hooks: {
			beforeChange: [guardTokenFields],
		},
		fields: [
			serverText("name"),
			{
				name: "user",
				type: "relationship",
				relationTo: userCollection,
				required: true,
				access: SERVER_ONLY,
				admin: {
					readOnly: true,
					position: "sidebar",
					description: "The user this connection acts as.",
				},
			},
			{
				name: "source",
				type: "text",
				required: true,
				access: SERVER_ONLY,
				validate: (value: unknown) =>
					CONNECTION_SOURCES.some((source) => source === value) ||
					`Must be one of ${CONNECTION_SOURCES.join(", ")}.`,
				admin: { readOnly: true, position: "sidebar" },
			},
			// What a connection is found by: `apiKey:<userId>` or `oauth:<random>`.
			{
				name: "slot",
				type: "text",
				required: true,
				unique: true,
				hidden: true,
				access: SERVER_ONLY,
			},
			/*
			 * Space-separated; implied scopes may be left out. Not required, so a
			 * row without scopes can still be trashed; such a row is refused.
			 */
			{
				name: "scopes",
				type: "text",
				defaultValue: "read",
				// An unchanged value passes, so a row whose app scope was removed can still be saved.
				validate: (
					value: unknown,
					{ previousValue }: { previousValue?: unknown },
				) => {
					if (!value || value === previousValue) {
						return true;
					}

					const { unknown } = parseScopes(
						typeof value === "string" ? value : "",
						known,
					);

					return (
						unknown.length === 0 || `Unknown scopes: ${unknown.join(", ")}.`
					);
				},
				admin: {
					components: {
						Field: {
							path: "@abinnovision/payloadcms-mcpx/admin",
							exportName: "McpxScopesField",
							clientProps: { choices: scopeChoices(options) },
						},
					},
				},
			},
			{
				name: "lastUsedAt",
				type: "date",
				access: SERVER_ONLY,
				admin: {
					readOnly: true,
					position: "sidebar",
					date: { pickerAppearance: "dayAndTime" },
					description: "Updated at most once an hour.",
				},
			},
			{
				name: "expiresAt",
				type: "date",
				admin: {
					position: "sidebar",
					date: { pickerAppearance: "dayAndTime" },
					description: "Refused from this time on. Leave empty for no expiry.",
				},
			},
			// Only token checks read these.
			serverText("clientId", { hidden: true }),
			serverText("clientKind", { hidden: true }),
			serverText("clientHost", {
				description: "The host that published the client's metadata.",
				condition: (data: Record<string, unknown>) =>
					Boolean(data["clientHost"]),
			}),
			serverText("redirectHost", {
				description: "Where the client receives its tokens.",
				condition: (data: Record<string, unknown>) =>
					Boolean(data["redirectHost"]),
			}),
			{ name: "accessHash", type: "text", ...HIDDEN_TOKEN },
			{ name: "accessExpiresAt", type: "date", ...HIDDEN_TOKEN },
			{ name: "refreshHash", type: "text", ...HIDDEN_TOKEN },
			{ name: "refreshExpiresAt", type: "date", ...HIDDEN_TOKEN },
		],
	};
};
