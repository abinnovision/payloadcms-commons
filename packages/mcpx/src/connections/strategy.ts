import { checkUser, parseBearer, relationId, toTime } from "../auth/resolve.js";
import { presetCapabilities } from "../capabilities.js";
import { findBySlots, touchConnection } from "./api-key.js";
import { CONNECTION_PRINCIPAL } from "./collection.js";
import {
	findConnectionRow,
	hashGrantSecret,
	parseGrantToken,
	sameGrantHash,
} from "./tokens.js";
import { legacySlots } from "../legacy/key.js";

import type { ConnectionRow } from "./tokens.js";
import type { DocumentId } from "../entity.js";
import type { NormalizedOptions } from "../options.js";
import type { McpxAuthResult } from "../types.js";
import type { AuthStrategy, Payload } from "payload";

// Module-private: only this module attaches or reads a connection.
const CONNECTION = Symbol("mcpx-connection");

// Rows whose unknown preset was already warned about in this process.
const warnedPresets = new Set<string>();

// Legacy rows whose use was already warned about in this process.
const warnedLegacy = new Set<string>();

let warnedUnmigrated = false;

/**
 * The name of mcpx's auth strategy on the admin user collection.
 */
const MCPX_STRATEGY = "mcpx";

/**
 * The auth of a connection: its row is live and not expired, its preset is
 * known, and its user passes {@link checkUser}. Otherwise `null`; an unknown
 * preset is warned about once per row.
 */
export const checkConnection = async (
	payload: Payload,
	options: NormalizedOptions,
	row: ConnectionRow | null | undefined,
	strategy: string,
): Promise<McpxAuthResult | null> => {
	const userId = relationId(row?.user);

	if (
		!row ||
		Boolean(row.deletedAt) ||
		userId === undefined ||
		toTime(row.expiresAt) <= Date.now()
	) {
		return null;
	}

	const capabilities = presetCapabilities(options, row.preset);

	if (!capabilities) {
		if (!warnedPresets.has(String(row.id))) {
			warnedPresets.add(String(row.id));
			payload.logger.warn({
				connectionId: row.id,
				preset: row.preset,
				msg: "[payloadcms-mcpx] Refused an MCP connection whose preset the config does not define.",
			});
		}

		return null;
	}

	const user = await checkUser(payload, options, userId);

	return user
		? {
				user: { ...user, _strategy: strategy },
				principal: `${CONNECTION_PRINCIPAL}${String(row.id)}`,
				capabilities,
			}
		: null;
};

/**
 * The auth of the connection `id`, under the same checks as at request time
 * apart from its credential, or `null`.
 */
export const resolveConnectionById = async (
	payload: Payload,
	options: NormalizedOptions,
	id: DocumentId,
): Promise<McpxAuthResult | null> =>
	await checkConnection(
		payload,
		options,
		await findConnectionRow(payload, id),
		MCPX_STRATEGY,
	);

/**
 * The connection auth mcpx's strategy attached to `user`, or `undefined`.
 */
export const connectionAuthOf = (user: unknown): McpxAuthResult | undefined =>
	typeof user === "object" && user !== null
		? (user as { [CONNECTION]?: McpxAuthResult })[CONNECTION]
		: undefined;

/*
 * The auth of a migrated 2.x key, deprecated until 4.0. Trashed rows are
 * looked up too, so only a key without any row asks for the migration.
 */
const resolveLegacyKey = async (
	payload: Payload,
	options: NormalizedOptions,
	slots: string[],
): Promise<McpxAuthResult | null> => {
	const row = await findBySlots(payload, slots);

	if (!row) {
		if (!warnedUnmigrated) {
			warnedUnmigrated = true;
			payload.logger.warn(
				"[payloadcms-mcpx] Refused a bearer token shaped like an mcpx 2.x API key without a connection. Run the mcpx 3.0 migration to keep 2.x keys working.",
			);
		}

		return null;
	}

	if (row.source !== "legacyKey") {
		return null;
	}

	const auth = await checkConnection(payload, options, row, MCPX_STRATEGY);

	if (auth) {
		if (!warnedLegacy.has(String(row.id))) {
			warnedLegacy.add(String(row.id));
			payload.logger.warn({
				connectionId: row.id,
				msg: "[payloadcms-mcpx] An mcpx 2.x API key authenticated. These keys stop working in mcpx 4.0; move the client to OAuth or a Payload API key.",
			});
		}

		await touchConnection(payload, row);
	}

	return auth;
};

/**
 * mcpx's auth strategy for the admin user collection. It answers only the
 * `Headers` objects the MCP endpoints built and marked, so an mcpx token never
 * authenticates REST, GraphQL or the admin. The marker check is its first
 * statement. Resolves an OAuth access token (`mcpx_at_`) or a migrated 2.x
 * key to its connection.
 */
export const createMcpxStrategy = (
	options: NormalizedOptions,
): AuthStrategy => ({
	name: MCPX_STRATEGY,
	authenticate: async ({ headers, payload }) => {
		if (!options.marked.has(headers)) {
			return { user: null };
		}

		const token = parseBearer(headers);
		const parsed = token === null ? null : parseGrantToken(token);
		// A grant token holds a dot, so it never takes this branch.
		const slots = token === null ? [] : legacySlots(payload, token);

		if (slots.length > 0) {
			const auth = await resolveLegacyKey(payload, options, slots);

			return { user: auth ? { ...auth.user, [CONNECTION]: auth } : null };
		}

		if (!options.oauth || parsed?.kind !== "at") {
			return { user: null };
		}

		const row = await findConnectionRow(payload, parsed.id);

		if (
			row?.source !== "oauth" ||
			!sameGrantHash(hashGrantSecret(parsed.secret), row.accessHash) ||
			!(toTime(row.accessExpiresAt) > Date.now())
		) {
			return { user: null };
		}

		const auth = await checkConnection(payload, options, row, MCPX_STRATEGY);

		return {
			user: auth ? { ...auth.user, [CONNECTION]: auth } : null,
		};
	},
});
