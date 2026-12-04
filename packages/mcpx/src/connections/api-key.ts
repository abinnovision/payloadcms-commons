import { toTime } from "../auth/resolve.js";
import { NO_REQ } from "../leases/lease.js";
import { CONNECTIONS_SLUG } from "../options.js";
import { checkConnection } from "./strategy.js";

import type { ConnectionRow } from "./tokens.js";
import type { DocumentId } from "../entity.js";
import type { NormalizedOptions } from "../options.js";
import type { McpxAuthResult } from "../types.js";
import type { Payload, PayloadRequest } from "payload";

const CONNECTIONS = CONNECTIONS_SLUG as never;

// A connection's `lastUsedAt` is refreshed at most this often.
const LAST_USED_INTERVAL_MS = 60 * 60 * 1000;

/**
 * The slot of a user's Payload API key connection: one per user, as Payload
 * allows one key per user.
 */
const apiKeySlot = (userId: DocumentId): string => `apiKey:${String(userId)}`;

/**
 * The connection in one of `slots`, trashed rows included: a trashed slot
 * refuses rather than starting over.
 */
export const findBySlots = async (
	payload: Payload,
	slots: string[],
	req?: PayloadRequest,
): Promise<ConnectionRow | undefined> =>
	(
		await payload.find({
			collection: CONNECTIONS,
			where: { slot: { in: slots } },
			trash: true,
			limit: 1,
			pagination: false,
			depth: 0,
			overrideAccess: true,
			showHiddenFields: true,
			...(req ? { req } : {}),
		})
	).docs[0];

/*
 * Without `req`, created in its own transaction: a unique violation from a
 * parallel first call cannot abort the request's. The loser reads the winner's
 * row, trashed ones included; any other failure is logged.
 */
const createRow = async (
	payload: Payload,
	userId: DocumentId,
	slot: string,
	req?: PayloadRequest,
): Promise<ConnectionRow | undefined> => {
	try {
		const row = (await payload.create({
			collection: CONNECTIONS,
			data: {
				user: userId,
				source: "apiKey",
				slot,
				name: "Payload API key",
				preset: "read",
			},
			overrideAccess: true,
			depth: 0,
			...(req ? { req } : {}),
		})) as ConnectionRow;

		payload.logger.info({
			connectionId: row.id,
			source: "apiKey",
			userId,
			preset: "read",
			msg: "[payloadcms-mcpx] Created an MCP connection for a Payload API key.",
		});

		return row;
	} catch (error) {
		const winner = await findBySlots(payload, [slot], req);

		if (winner === undefined) {
			payload.logger.warn({
				err: error,
				userId,
				msg: "[payloadcms-mcpx] Could not create an MCP connection for a Payload API key.",
			});
		}

		return winner;
	}
};

/**
 * Records a use of `row` at most once an hour. Through the adapter, which runs
 * no hooks, and without `req`. A failed write must not refuse the request.
 */
export const touchConnection = async (
	payload: Payload,
	row: ConnectionRow,
): Promise<void> => {
	const lastUsed = toTime(row.lastUsedAt);

	if (
		!Number.isNaN(lastUsed) &&
		Date.now() - lastUsed < LAST_USED_INTERVAL_MS
	) {
		return;
	}

	try {
		await payload.db.updateOne({
			collection: CONNECTIONS_SLUG,
			id: row.id,
			data: { lastUsedAt: new Date().toISOString() },
			req: NO_REQ,
		});
	} catch (error) {
		payload.logger.warn({
			err: error,
			connectionId: row.id,
			msg: "[payloadcms-mcpx] Could not record the last use of an MCP connection.",
		});
	}
};

/**
 * The auth of the user's Payload API key connection, created at `read` on
 * first use. A trashed row refuses, so a connection deleted in the admin is
 * not re-created.
 */
export const resolveApiKeyConnection = async (
	payload: Payload,
	options: NormalizedOptions,
	userId: DocumentId,
): Promise<McpxAuthResult | null> => {
	const slot = apiKeySlot(userId);
	const row =
		(await findBySlots(payload, [slot])) ??
		(await createRow(payload, userId, slot));
	const auth = await checkConnection(payload, options, row, "api-key");

	if (auth && row) {
		await touchConnection(payload, row);
	}

	return auth;
};

/**
 * Creates the user's Payload API key connection at `read` unless its slot
 * already has a row, trashed ones included, so a revoked key stays revoked.
 * Inside `req`'s transaction: the user row it references may not be committed
 * yet.
 */
export const ensureApiKeyConnection = async (
	req: PayloadRequest,
	userId: DocumentId,
): Promise<void> => {
	const slot = apiKeySlot(userId);

	if ((await findBySlots(req.payload, [slot], req)) === undefined) {
		await createRow(req.payload, userId, slot, req);
	}
};
