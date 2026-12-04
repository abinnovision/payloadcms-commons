import { relationId, toTime } from "../auth/resolve.js";
import { legacySlot } from "../legacy/key.js";
import { CONNECTIONS_SLUG, MCPX_OPTIONS } from "../options.js";
import { mapPreset } from "./map-preset.js";

import type { NormalizedOptions } from "../options.js";
import type { Payload, PayloadRequest } from "payload";

/**
 * What Payload passes a migration, on every database adapter.
 */
export interface McpxMigrationArgs {
	payload: Payload;
	req: PayloadRequest;
}

interface LegacyKeyRow {
	id: number | string;
	user?: unknown;
	label?: unknown;
	enabled?: unknown;
	expiresAt?: unknown;
	lastUsedAt?: unknown;
	apiKeyIndex?: unknown;
	capabilities?: unknown;
}

const CONNECTIONS = CONNECTIONS_SLUG as never;

// Read from the config: Payload's migrate CLI and `prodMigrations` run before `onInit`.
const configuredOptions = (payload: Payload): NormalizedOptions => {
	const custom = payload.config.custom as
		Record<symbol, NormalizedOptions | undefined> | undefined;
	const options = custom?.[MCPX_OPTIONS];

	if (options === undefined) {
		throw new Error(
			"[payloadcms-mcpx] The plugin is not installed on this Payload instance.",
		);
	}

	return options;
};

const legacyRows = async ({
	payload,
	req,
}: McpxMigrationArgs): Promise<LegacyKeyRow[]> =>
	(
		await payload.find({
			collection: configuredOptions(payload).legacyApiKeysSlug as never,
			pagination: false,
			depth: 0,
			overrideAccess: true,
			showHiddenFields: true,
			req,
		})
	).docs;

/**
 * Copies the mcpx 2.x API keys into `legacyKey` connections on the smallest
 * covering built-in preset, logging each key and every widened or narrowed
 * one. A key whose slot exists, trashed included, is skipped, so a second run
 * copies nothing and a revoked key is never re-created. Disabled, expired and
 * orphaned keys are skipped.
 */
export const up = async (args: McpxMigrationArgs): Promise<void> => {
	const { payload, req } = args;
	const options = configuredOptions(payload);
	const counts = { copied: 0, skipped: 0, changed: 0 };
	const rows = await legacyRows(args);

	if (options.exposeAll && rows.length > 0) {
		payload.logger.warn(
			"[payloadcms-mcpx] `collections` is unset, so 2.x key capabilities cannot be read; copied keys start at read.",
		);
	}

	for (const row of rows) {
		const userId = relationId(row.user);
		const skip = (reason: string) => {
			counts.skipped += 1;
			payload.logger.info({
				legacyKeyId: row.id,
				msg: `[payloadcms-mcpx] Skipped an mcpx 2.x API key: ${reason}.`,
			});
		};

		if (typeof row.apiKeyIndex !== "string" || userId === undefined) {
			skip("it has no key index or no user");
			continue;
		}

		const slot = legacySlot(row.apiKeyIndex);
		// Sequential on purpose: every write joins the migration's transaction.
		// eslint-disable-next-line no-await-in-loop
		const { totalDocs } = await payload.count({
			collection: CONNECTIONS,
			where: { slot: { equals: slot } },
			trash: true,
			overrideAccess: true,
			req,
		});

		if (totalDocs > 0) {
			skip("it was copied before");
			continue;
		}

		if (row.enabled !== true || toTime(row.expiresAt) <= Date.now()) {
			skip("it is disabled or expired");
			continue;
		}

		const { preset, widened, narrowed } = mapPreset(options, row.capabilities);
		// eslint-disable-next-line no-await-in-loop
		const connection = await payload.create({
			collection: CONNECTIONS,
			data: {
				user: userId,
				source: "legacyKey",
				slot,
				keyIndex: row.apiKeyIndex,
				name: typeof row.label === "string" ? row.label : "mcpx 2.x API key",
				preset,
				expiresAt: row.expiresAt ?? null,
				lastUsedAt: row.lastUsedAt ?? null,
			},
			overrideAccess: true,
			depth: 0,
			req,
		});
		const log = {
			legacyKeyId: row.id,
			connectionId: connection.id,
			userId,
			preset,
		};

		counts.copied += 1;

		if (widened.length > 0 || narrowed.length > 0) {
			counts.changed += 1;
			payload.logger.warn({
				...log,
				widened,
				narrowed,
				msg: `[payloadcms-mcpx] Copied an mcpx 2.x API key on preset "${preset}", which changes what it may do.`,
			});
		} else {
			payload.logger.info({
				...log,
				msg: `[payloadcms-mcpx] Copied an mcpx 2.x API key on preset "${preset}".`,
			});
		}
	}

	payload.logger.info({
		...counts,
		msg: `[payloadcms-mcpx] Copied ${String(counts.copied)} mcpx 2.x API keys into connections (${String(counts.changed)} with changed rights), skipped ${String(counts.skipped)}.`,
	});
};

/**
 * Deletes the `legacyKey` connections whose slot matches a 2.x key, which
 * only {@link up} creates. Trashed ones stay, so their keys remain revoked
 * after another `up`. Preset edits on copied rows are lost.
 */
export const down = async (args: McpxMigrationArgs): Promise<void> => {
	const { payload, req } = args;
	const slots = (await legacyRows(args)).flatMap((row) =>
		typeof row.apiKeyIndex === "string" ? [legacySlot(row.apiKeyIndex)] : [],
	);

	if (slots.length === 0) {
		return;
	}

	const { docs } = await payload.delete({
		collection: CONNECTIONS,
		where: {
			and: [{ source: { equals: "legacyKey" } }, { slot: { in: slots } }],
		},
		overrideAccess: true,
		depth: 0,
		req,
	});

	payload.logger.info(
		`[payloadcms-mcpx] Deleted ${String(docs.length)} connections copied from mcpx 2.x API keys.`,
	);
};
