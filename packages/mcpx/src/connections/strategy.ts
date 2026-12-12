import { CONNECTION_PRESETS, CONNECTION_PRINCIPAL } from "./collection.js";
import { checkUser, parseBearer, relationId, toTime } from "../auth/resolve.js";
import { BUILTIN_SCOPES, parseScopes } from "../scopes.js";
import {
	findConnectionRow,
	hashGrantSecret,
	parseGrantToken,
	sameGrantHash,
} from "./tokens.js";

import type { ConnectionRow } from "./tokens.js";
import type { DocumentId } from "../entity.js";
import type { NormalizedOptions } from "../options.js";
import type { McpxAuthResult } from "../types.js";
import type { AuthStrategy, Payload } from "payload";

// Module-private: only this module attaches or reads a connection.
const CONNECTION = Symbol("mcpx-connection");

// Rows whose unknown preset was already warned about in this process.
const warnedPresets = new Set<string>();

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

	const preset = CONNECTION_PRESETS.find(({ name }) => name === row.preset);

	if (!preset) {
		if (!warnedPresets.has(String(row.id))) {
			warnedPresets.add(String(row.id));
			payload.logger.warn({
				connectionId: row.id,
				preset: row.preset,
				msg: "[payloadcms-mcpx] Refused an MCP connection whose preset is unknown.",
			});
		}

		return null;
	}

	const user = await checkUser(payload, options, userId);

	return user
		? {
				user: { ...user, _strategy: strategy },
				principal: `${CONNECTION_PRINCIPAL}${String(row.id)}`,
				scopes: parseScopes(preset.scopes, BUILTIN_SCOPES).scopes,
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

/**
 * mcpx's auth strategy for the admin user collection. It answers only the
 * `Headers` objects the MCP endpoints built and marked, so an mcpx token never
 * authenticates REST, GraphQL or the admin. The marker check is its first
 * statement. Resolves an OAuth access token (`mcpx_at_`) to its connection.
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
