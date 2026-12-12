import crypto from "node:crypto";
import { isValidID } from "payload";

import { checkUser, relationId, toTime } from "../auth/resolve.js";
import { generateApiKey } from "../keys.js";
import {
	claimLease,
	leaseKvSlug,
	leasesWith,
	NO_REQ,
	unexpired,
} from "../leases/lease.js";
import { CONNECTIONS_SLUG } from "../options.js";

import type { DocumentId } from "../entity.js";
import type { NormalizedOptions } from "../options.js";
import type { AuthletUser, TokenHooks } from "authlet";
import type { Payload } from "payload";

const TOKEN = /^mcpx_(at|rt)_([A-Za-z0-9-]{1,64})\.([A-Za-z0-9_-]{43})$/;

const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// Lifetime of an unredeemed code's refresh token and of a used-token marker.
const PENDING_TTL_MS = 10 * 60 * 1000;
const PURGE_EVERY_MS = 60_000;

// Only the used marker is ever written; the claim's delete matches no row.
const REFRESH_LEASE = {
	prefix: "mcpx-refresh:",
	usedPrefix: "mcpx-refresh-used:",
};

const CONNECTIONS = CONNECTIONS_SLUG as never;

const lastPurge = new WeakMap<Payload, number>();

/**
 * What the user allowed on the consent page: the granted scopes,
 * space-separated, implied ones included.
 */
export interface GrantAuthorization {
	scopes: string;
}

/**
 * The consenting user: authlet's id plus the id Payload stores.
 */
export interface GrantUser extends AuthletUser {
	payloadId: DocumentId;
}

/**
 * The Payload instance, filled once `onInit` ran.
 */
export interface PayloadHolder {
	payload?: Payload;
}

/**
 * A grant token as its parts, or `null` for anything not shaped like one.
 */
export const parseGrantToken = (
	token: string,
): null | { kind: "at" | "rt"; id: string; secret: string } => {
	const match = TOKEN.exec(token);

	return match
		? { kind: match[1] as "at" | "rt", id: match[2]!, secret: match[3]! }
		: null;
};

export const formatGrantToken = (
	kind: "at" | "rt",
	id: DocumentId,
	secret: string,
): string => `mcpx_${kind}_${String(id)}.${secret}`;

/**
 * The stored form of a token secret.
 */
export const hashGrantSecret = (secret: string): string =>
	crypto.createHash("sha256").update(secret).digest("hex");

/**
 * Whether `stored` is the hash `hash`, compared in constant time.
 */
export const sameGrantHash = (hash: string, stored: unknown): boolean => {
	if (typeof stored !== "string") {
		return false;
	}

	const expected = Buffer.from(stored);
	const actual = Buffer.from(hash);

	return (
		expected.length === actual.length &&
		crypto.timingSafeEqual(expected, actual)
	);
};

const iso = (time: number): string => new Date(time).toISOString();

/*
 * Deletes OAuth connections whose refresh token or own expiry passed, which
 * covers codes never redeemed, trashed OAuth connections, and expired
 * used-token markers. At most once a minute per Payload instance. Scoped to
 * `oauth`, so a Payload API key row with a past `expiresAt` stays, and is
 * never re-created at first use.
 */
const purge = async (payload: Payload): Promise<void> => {
	const now = Date.now();

	if (now - (lastPurge.get(payload) ?? 0) < PURGE_EVERY_MS) {
		return;
	}

	lastPurge.set(payload, now);

	await payload.delete({
		collection: CONNECTIONS,
		where: {
			and: [
				{ source: { equals: "oauth" } },
				{
					or: [
						{ refreshExpiresAt: { less_than_equal: iso(now) } },
						{ expiresAt: { less_than_equal: iso(now) } },
						{ deletedAt: { exists: true } },
					],
				},
			],
		},
		trash: true,
		overrideAccess: true,
		depth: 0,
	});

	const slug = leaseKvSlug(payload.config)!;
	const expired = (
		await leasesWith(payload, slug, [REFRESH_LEASE.usedPrefix])
	).filter((row) => unexpired(row, now) === undefined);

	if (expired.length > 0) {
		await payload.db.deleteMany({
			collection: slug,
			where: { key: { in: expired.map((row) => row.key) } },
			req: NO_REQ,
		});
	}
};

/**
 * A connection row as token checks read it, hidden token fields included.
 */
export interface ConnectionRow {
	id: DocumentId;
	user?: unknown;
	source?: unknown;
	clientId?: unknown;
	scopes?: unknown;
	expiresAt?: unknown;
	lastUsedAt?: unknown;
	deletedAt?: unknown;
	accessHash?: unknown;
	accessExpiresAt?: unknown;
	refreshHash?: unknown;
	refreshExpiresAt?: unknown;
}

/**
 * The untrashed connection `id` with its token fields, or `null` when no row
 * has it. An id that can't be one of the collection's ids is `null` too;
 * database errors are thrown, so an outage never reads as a revoked token.
 */
export const findConnectionRow = async (
	payload: Payload,
	id: DocumentId,
): Promise<ConnectionRow | null> => {
	const idType =
		payload.collections[CONNECTIONS_SLUG]?.customIDType ??
		payload.db.defaultIDType;
	// Number, not parseFloat as Payload's dataloader does, so "12abc" is no id.
	const sanitized = idType === "number" ? Number(id) : id;

	if (!isValidID(sanitized, idType)) {
		return null;
	}

	return await payload.findByID({
		collection: CONNECTIONS,
		id: sanitized,
		depth: 0,
		overrideAccess: true,
		showHiddenFields: true,
		disableErrors: true,
	});
};

/**
 * authlet's token hooks over the connection collection. Each refuses with `null`
 * before `onInit` filled `holder`. Errors are thrown, so Payload logs them and
 * answers 500 instead of an `invalid_grant` that makes the client drop its token.
 */
export const grantTokenHooks = (
	options: NormalizedOptions,
	holder: PayloadHolder,
): TokenHooks<GrantAuthorization, GrantUser> => ({
	issue: async ({ user, client, authorization }) => {
		const { payload } = holder;

		if (!payload) {
			return null;
		}

		if (!(await checkUser(payload, options, user.payloadId))) {
			return null;
		}

		await purge(payload);

		const secret = generateApiKey();
		const row = await payload.create({
			collection: CONNECTIONS,
			data: {
				user: user.payloadId,
				source: "oauth",
				slot: `oauth:${generateApiKey()}`,
				name: client.name,
				clientId: client.id,
				clientKind: client.kind,
				...(client.kind === "metadata" ? { clientHost: client.host } : {}),
				redirectHost: new URL(client.redirectUri).host,
				scopes: authorization.scopes,
				refreshHash: hashGrantSecret(secret),
				refreshExpiresAt: iso(Date.now() + PENDING_TTL_MS),
			},
			overrideAccess: true,
			depth: 0,
		});

		return { refreshToken: formatGrantToken("rt", row.id, secret) };
	},

	// authlet's `scope` is ignored: every request reads the row's `scopes`.
	refresh: async ({ refreshToken, client }) => {
		const { payload } = holder;

		if (!payload) {
			return null;
		}

		const parsed = parseGrantToken(refreshToken);

		// A detected reuse revokes the connection.
		const revoke = async (
			id: DocumentId,
			reason: "claim" | "hash",
		): Promise<null> => {
			await payload.delete({
				collection: CONNECTIONS,
				id,
				overrideAccess: true,
				depth: 0,
			});
			payload.logger.warn({
				connectionId: id,
				clientId: client.id,
				reason,
				msg: "[payloadcms-mcpx] Revoked an OAuth connection whose refresh token was reused.",
			});

			return null;
		};

		await purge(payload);

		if (parsed?.kind !== "rt") {
			return null;
		}

		const row = await findConnectionRow(payload, parsed.id);
		const now = Date.now();
		const userId = relationId(row?.user);

		if (
			row?.source !== "oauth" ||
			userId === undefined ||
			row.clientId !== client.id ||
			toTime(row.expiresAt) <= now ||
			!(toTime(row.refreshExpiresAt) > now) ||
			!(await checkUser(payload, options, userId))
		) {
			return null;
		}

		const usedHash = hashGrantSecret(parsed.secret);

		if (!sameGrantHash(usedHash, row.refreshHash)) {
			return await revoke(row.id, "hash");
		}

		if (
			!(await claimLease(
				payload,
				leaseKvSlug(payload.config)!,
				REFRESH_LEASE,
				usedHash,
				now + PENDING_TTL_MS,
			))
		) {
			return await revoke(row.id, "claim");
		}

		const accessSecret = generateApiKey();
		const refreshSecret = generateApiKey();
		/*
		 * No hooks and no re-read, so a deleted row is never recreated. A row
		 * trashed meanwhile may receive the hashes, but token checks skip
		 * trashed rows and a restore clears them.
		 */
		const updated: unknown = await payload.db.updateOne({
			collection: CONNECTIONS_SLUG,
			id: row.id,
			data: {
				accessHash: hashGrantSecret(accessSecret),
				accessExpiresAt: iso(now + ACCESS_TTL_MS),
				refreshHash: hashGrantSecret(refreshSecret),
				refreshExpiresAt: iso(now + REFRESH_TTL_MS),
				lastUsedAt: iso(now),
			},
			req: NO_REQ,
		});

		if (!updated) {
			return null;
		}

		return {
			accessToken: formatGrantToken("at", row.id, accessSecret),
			refreshToken: formatGrantToken("rt", row.id, refreshSecret),
			expiresIn: ACCESS_TTL_MS / 1000,
		};
	},

	/*
	 * Trashes the connection for a current token of the client's own; anything
	 * else is ignored. The trash clears the token fields (`guardTokenFields`).
	 */
	revoke: async ({ token, tokenType, client }) => {
		const { payload } = holder;
		const parsed = parseGrantToken(token);
		const kind = tokenType === "refresh_token" ? "rt" : "at";

		if (!payload || parsed?.kind !== kind) {
			return;
		}

		const row = await findConnectionRow(payload, parsed.id);

		if (
			row?.source !== "oauth" ||
			row.clientId !== client.id ||
			!sameGrantHash(
				hashGrantSecret(parsed.secret),
				kind === "rt" ? row.refreshHash : row.accessHash,
			)
		) {
			return;
		}

		await payload.update({
			collection: CONNECTIONS,
			id: row.id,
			data: { deletedAt: iso(Date.now()) },
			overrideAccess: true,
			depth: 0,
		});
		payload.logger.info({
			connectionId: row.id,
			clientId: client.id,
			msg: "[payloadcms-mcpx] Revoked an OAuth connection at its client's request.",
		});
	},
});
