import {
	fieldIsVirtual,
	hasDraftsEnabled,
	hasLocalizeStatusEnabled,
} from "payload/shared";

import { fail } from "./errors.js";
import { hash } from "./hash.js";
import { isPlainObject } from "./walk.js";

import type { DummyDocumentId, DummyRecord, DummyStored } from "./types.js";
import type {
	FlattenedField,
	Payload,
	SanitizedCollectionConfig,
	SanitizedGlobalConfig,
} from "payload";

/* The store is shared with the app, so only keys below this are touched. */
const PREFIX = "payloadcms-dummy:";

/** What the seeds wrote to this database, kept in `payload.kv`. */
export interface DummyLedger {
	/** The record stored for a natural key, whichever document it names. */
	get: (slug: string, key: string) => DummyRecord | undefined;
	/**
	 * The record of a stored document. One stored under another key is moved to
	 * this one, so a changed `naturalKeys` entry keeps what the seed owns.
	 */
	claim: (
		slug: string,
		key: string,
		stored: DummyStored,
	) => Promise<DummyRecord | undefined>;
	/**
	 * Whether nothing but a seed run has saved the record's document. Settled
	 * before the first write, so a hook of this run does not look like an edit.
	 */
	owns: (record: DummyRecord) => boolean;
	/** The record's document as stored, undefined once it is gone. */
	read: (record: DummyRecord) => Promise<DummyStored | undefined>;
	/** Stores the record of a document this run wrote. */
	save: (record: DummyRecord) => Promise<void>;
	forget: (record: DummyRecord) => Promise<void>;
	records: () => readonly DummyRecord[];
	/** Takes in what hooks and raw writes of this run did to owned documents. */
	settle: () => Promise<void>;
}

/** Tells documents apart, also where the database reuses a deleted one's id. */
export const identityOf = (
	slug: string,
	stored: Pick<DummyRecord, "createdAt" | "id">,
): string => JSON.stringify([slug, stored.id, stored.createdAt]);

/**
 * Reads a document, or a global where `id` is undefined, as its latest save
 * left it. Every locale is read, because a draft may move `updatedAt` in its
 * own locale only.
 *
 * Answers undefined for a missing document and for a global nobody has saved.
 */
export const readStored = async (
	payload: Payload,
	slug: string,
	id: DummyDocumentId | undefined,
): Promise<DummyStored | undefined> => {
	const query = {
		draft: true,
		locale: "all",
		depth: 0,
		overrideAccess: true,
	} as const;

	if (id !== undefined) {
		const found: DummyStored | null = await payload.findByID({
			...query,
			collection: slug,
			id,
			trash: true,
			disableErrors: true,
		});

		return found ?? undefined;
	}

	const found: DummyStored = await payload.findGlobal({ ...query, slug });

	/* Some adapters number a global's row, and it identifies nothing. */
	delete found.id;

	return found.createdAt || found.updatedAt ? found : undefined;
};

/* The field types that Payload's SQL schema keeps in the row of a document. */
const COLUMN_TYPES = new Set<string>([
	"checkbox",
	"code",
	"date",
	"email",
	"json",
	"number",
	"point",
	"radio",
	"relationship",
	"richText",
	"select",
	"slug",
	"text",
	"textarea",
	"upload",
]);

const hasColumn = (fields: readonly FlattenedField[]): boolean =>
	fields.some((field) => {
		const hooks = "hooks" in field ? field.hooks : undefined;

		if (
			["createdAt", "id", "updatedAt"].includes(field.name) ||
			field.localized ||
			field.hidden ||
			fieldIsVirtual(field) ||
			hooks?.beforeValidate?.length ||
			hooks?.beforeChange?.length
		) {
			return false;
		}

		if (field.type === "group" || field.type === "tab") {
			return hasColumn(field.flattenedFields);
		}

		return (
			COLUMN_TYPES.has(field.type) &&
			!("hasMany" in field && field.hasMany) &&
			!("relationTo" in field && Array.isArray(field.relationTo))
		);
	});

/**
 * Whether every save of a config's document or global moves its `updatedAt`.
 * The SQL adapters do not store it when the row has no other column to write:
 * every field is in a table of its own, hidden from the save, or may be emptied
 * by its hook.
 */
export const marksSaves = (
	config: SanitizedCollectionConfig | SanitizedGlobalConfig,
): boolean =>
	(hasDraftsEnabled(config) && !hasLocalizeStatusEnabled(config)) ||
	hasColumn(config.flattenedFields);

/* Without empty values, so a field the config gains later changes nothing. */
const filled = (value: unknown): unknown => {
	if (Array.isArray(value)) {
		return value.length > 0 ? value.map(filled) : undefined;
	}

	if (!isPlainObject(value)) {
		return value ?? undefined;
	}

	const entries = Object.entries(value)
		.map(([key, it]) => [key, filled(it)] as const)
		.filter(([, it]) => it !== undefined);

	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
};

/* Read from the adapter, because hooks and default values may add to it. */
const hashContent = async (
	payload: Payload,
	{ slug, id }: DummyRecord,
): Promise<string> => {
	const stored: DummyStored | null =
		id === undefined
			? await payload.db.findGlobal({ slug, locale: "all" })
			: await payload.db.findOne({
					collection: slug,
					where: { id: { equals: id } },
					locale: "all",
					joins: false,
				});

	return hash([
		filled({ ...stored, createdAt: undefined, updatedAt: undefined }),
	]);
};

const kvKey = ({ slug, key }: Pick<DummyRecord, "key" | "slug">): string =>
	`${PREFIX}${slug}:${hash(key)}`;

const readRecords = async (payload: Payload): Promise<DummyRecord[]> => {
	const names = await payload.kv.keys();
	const records: DummyRecord[] = [];

	for (const name of names.filter((it) => it.startsWith(PREFIX))) {
		// eslint-disable-next-line no-await-in-loop -- the store has no bulk read
		const record = await payload.kv.get<DummyRecord>(name);

		if (record) {
			records.push(record);
		}
	}

	return records;
};

/**
 * Reads every record and settles which documents the seed owns.
 *
 * @param payload The initialised Payload instance.
 * @param plan Whether changes stay in memory, for a run that must not write.
 */
export const openLedger = async (
	payload: Payload,
	plan: boolean,
): Promise<DummyLedger> => {
	const { collections, globals } = payload.config;
	const records = new Map<string, DummyRecord>();
	const owned = new Set<string>();

	const configOf = ({ slug, id }: DummyRecord) =>
		(id === undefined ? globals : collections).find((it) => it.slug === slug);

	const read: DummyLedger["read"] = async (record) => {
		const stored = await readStored(payload, record.slug, record.id);

		return stored &&
			identityOf(record.slug, stored) === identityOf(record.slug, record)
			? stored
			: undefined;
	};

	const put = async (record: DummyRecord): Promise<void> => {
		if (!plan) {
			/* A store may keep an undefined value as null. */
			await payload.kv.set(
				kvKey(record),
				Object.fromEntries(
					Object.entries(record).filter(([, it]) => it !== undefined),
				),
			);
		}

		records.set(kvKey(record), record);
	};

	const forget: DummyLedger["forget"] = async (record) => {
		if (!plan) {
			await payload.kv.delete(kvKey(record));
		}

		records.delete(kvKey(record));
	};

	/* What a record needs to tell a save that `updatedAt` does not show. */
	const contentOf = async (
		record: DummyRecord,
	): Promise<string | undefined> => {
		const config = configOf(record);

		return plan || !config || marksSaves(config)
			? undefined
			: await hashContent(payload, record);
	};

	const owns: DummyLedger["owns"] = (record) =>
		owned.has(identityOf(record.slug, record));

	const claim: DummyLedger["claim"] = async (slug, key, stored) => {
		const identity = identityOf(slug, stored);
		const present = records.get(kvKey({ slug, key }));
		/* Without `createdAt`, another key's record may name a deleted document. */
		const others = stored.createdAt === undefined ? [] : records.values();
		const record = [present, ...others].find(
			(it) => it && identityOf(it.slug, it) === identity,
		);

		if (!record || record.key === key) {
			return record;
		}

		const moved = { ...record, key };

		await put(moved);

		/* Two documents that trade keys must not cost one of them its record. */
		if (present) {
			await put({ ...present, key: record.key });
		} else {
			await forget(record);
		}

		return moved;
	};

	const found = await readRecords(payload).catch((error: unknown) =>
		fail(
			"The seed's records could not be read from the payload-kv table. If it " +
				"is missing, create and run the app's migrations.",
			{ cause: error },
		),
	);

	for (const record of found) {
		const config = configOf(record);

		/* Another branch may declare a collection this config does not have. */
		if (!config) {
			continue;
		}

		records.set(kvKey(record), record);

		// eslint-disable-next-line no-await-in-loop -- one read per record
		const stored = await read(record);

		if (
			stored &&
			stored.updatedAt === record.savedAt &&
			(record.content === undefined
				? marksSaves(config)
				: // eslint-disable-next-line no-await-in-loop -- as above
					record.content === (await hashContent(payload, record)))
		) {
			owned.add(identityOf(record.slug, record));
		}
	}

	return {
		get: (slug, key) => records.get(kvKey({ slug, key })),
		claim,
		owns,
		read,
		save: async (record) => {
			await put({ ...record, content: await contentOf(record) });
			owned.add(identityOf(record.slug, record));
		},
		forget,
		records: () => [...records.values()],
		settle: async () => {
			if (plan) {
				return;
			}

			for (const record of [...records.values()].filter(owns)) {
				// eslint-disable-next-line no-await-in-loop -- one read per record
				const stored = await read(record);

				if (stored === undefined) {
					continue;
				}

				// eslint-disable-next-line no-await-in-loop -- as above
				const content = await contentOf(record);

				if (stored.updatedAt !== record.savedAt || content !== record.content) {
					// eslint-disable-next-line no-await-in-loop -- as above
					await put({ ...record, savedAt: stored.updatedAt, content });
				}
			}
		},
	};
};
