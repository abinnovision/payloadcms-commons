import { identityOf } from "./ledger.js";
import { describeRef } from "./ref.js";
import { applyRefs, collectRefs } from "./resolve.js";

import type {
	DummyDocumentId,
	DummyKey,
	DummyRecord,
	DummyRef,
	DummyStored,
} from "./types.js";
import type { CollectionSlug, Payload, Where } from "payload";

/** Resolves a natural key to a document, from the run or the database. */
export interface DummyIndexStore {
	/** Remembers the document of an entry, so a later ref needs no query. */
	record: (
		collection: CollectionSlug,
		key: string,
		id: DummyDocumentId,
		createdAt?: string,
	) => void;
	/**
	 * Tells that a plan would write a stored document. A run gives it back the
	 * key its seed declares, so the key it has in the database finds it no more.
	 */
	supersede: (collection: string, stored: DummyStored) => void;
	/** The stored document a natural key names, a trashed one included. */
	locate: (
		collection: CollectionSlug,
		key: unknown,
	) => Promise<DummyStored | undefined>;
	/** Looks up the keys a walk is about to need. */
	warm: (refs: readonly DummyRef[]) => Promise<void>;
	/** The id for a ref, if known. Synchronous, so a walk can stay structural. */
	get: (ref: DummyRef) => DummyDocumentId | undefined;
	/** The same with the target's `createdAt`, which a reused id does not share. */
	target: (ref: DummyRef) => unknown;
	/** Drops the known ids, which the code of a call may have made stale. */
	forget: () => void;
	/** Whether an entry, a ref or an `id` of this run found a record's document. */
	located: (record: DummyRecord) => boolean;
	/** The keys this run's entries named, for an unresolved-ref message. */
	keysIn: (collection: CollectionSlug) => readonly string[];
	/** Whether an entry of this run named a document of the collection. */
	touched: (collection: CollectionSlug) => boolean;
}

const PLANNED = "planned:";

/** Stands in for the id of a document a plan would create. */
export const plannedId = (key: string): DummyDocumentId => `${PLANNED}${key}`;

export interface IndexStoreDeps {
	payload: Payload;
	/** Answers the query that finds a document by its natural key. */
	keyWhere: (collection: CollectionSlug, key: unknown) => Where;
	/** A natural key as one string that does not depend on ids. */
	identify: (collection: CollectionSlug, key: unknown) => string;
	/** Whether Payload picks the key itself, as it does an upload's filename. */
	renames: (collection: CollectionSlug) => boolean;
	/** The record an earlier run left for a key. */
	recorded: (
		collection: CollectionSlug,
		key: string,
	) => DummyRecord | undefined;
	records: () => readonly DummyRecord[];
}

/**
 * Creates the natural-key index for one run.
 *
 * `warm` falls back to the database so a run with `--only`, or a re-run without
 * `--fresh`, resolves against what an earlier run wrote. Only positive lookups
 * are cached: a key missing now may be written by a later seed.
 */
export const createIndexStore = (deps: IndexStoreDeps): DummyIndexStore => {
	const { payload, identify } = deps;
	const found = new Map<
		string,
		{ id: DummyDocumentId; createdAt: string | undefined }
	>();
	const seen = new Set<string>();
	const superseded = new Set<string>();
	const written = new Map<string, Set<string>>();

	const slotOf = (ref: { collection: string; key: DummyKey }): string =>
		`${ref.collection}:${identify(ref.collection, ref.key)}`;

	const remember = (
		collection: string,
		key: string,
		target: { id: DummyDocumentId; createdAt: string | undefined },
	): void => {
		found.set(`${collection}:${key}`, target);
		seen.add(identityOf(collection, target));
	};

	const record: DummyIndexStore["record"] = (
		collection,
		key,
		id,
		createdAt,
	) => {
		remember(collection, key, { id, createdAt });

		const keys = written.get(collection) ?? new Set<string>();

		keys.add(key);
		written.set(collection, keys);
	};

	const get: DummyIndexStore["get"] = (ref) => found.get(slotOf(ref))?.id;

	const query = async (
		collection: CollectionSlug,
		where: Where,
	): Promise<DummyStored[]> => {
		const { docs } = await payload.find({
			collection,
			where,
			depth: 0,
			pagination: false,
			trash: true,
			overrideAccess: true,
		});

		return docs;
	};

	const findByKey = async (
		collection: CollectionSlug,
		key: unknown,
		recorded: DummyRecord | undefined,
	): Promise<DummyStored | undefined> => {
		/* No query can name a document a plan would create, and none refers to it. */
		const { value, unresolved } = applyRefs(key, (ref) => {
			const id = get(ref);

			return String(id).startsWith(PLANNED) ? undefined : id;
		});

		if (unresolved.length > 0) {
			return undefined;
		}

		const taken = new Set(superseded);

		/* A name Payload picked for one upload may be the key of another. */
		if (deps.renames(collection)) {
			for (const it of deps.records()) {
				if (it.slug === collection && it.key !== recorded?.key) {
					taken.add(identityOf(collection, it));
				}
			}
		}

		const ownIdentity = recorded && identityOf(collection, recorded);
		/* Live before trashed, then the seed's own before a copy of it. */
		const rank = (it: DummyStored): number =>
			(it.deletedAt ? 2 : 0) +
			(identityOf(collection, it) === ownIdentity ? 0 : 1);
		const found = await query(collection, deps.keyWhere(collection, value));

		return found
			.filter((it) => !taken.has(identityOf(collection, it)))
			.sort((a, b) => rank(a) - rank(b))[0];
	};

	/*
	 * Finds the document a record names, whatever its key is now. Without
	 * `createdAt`, its id may have been given to somebody else's document.
	 */
	const findRecorded = async (
		record: DummyRecord | undefined,
	): Promise<DummyStored | undefined> => {
		if (record?.createdAt === undefined) {
			return undefined;
		}

		const [found] = await query(record.slug, { id: { equals: record.id } });

		return found?.createdAt === record.createdAt ? found : undefined;
	};

	const locate: DummyIndexStore["locate"] = async (collection, key) => {
		const name = identify(collection, key);
		const recorded = deps.recorded(collection, name);

		await warm(collectRefs(key));

		const own = deps.renames(collection)
			? await findRecorded(recorded)
			: undefined;
		/*
		 * A person may have changed the key field or replaced the file. The record
		 * still names the document, so it is neither written a second time nor lost
		 * to the refs that point at it.
		 */
		const stored =
			own && !own.deletedAt
				? own
				: ((await findByKey(collection, key, recorded)) ??
					(await findRecorded(recorded)));

		if (stored?.id !== undefined) {
			remember(collection, name, {
				id: stored.id,
				createdAt: stored.createdAt,
			});
		}

		return stored;
	};

	const warm: DummyIndexStore["warm"] = async (refs) => {
		for (const [slot, ref] of new Map(refs.map((it) => [slotOf(it), it]))) {
			if (!found.has(slot)) {
				// eslint-disable-next-line no-await-in-loop -- one lookup per unknown key, and the set is small
				await locate(ref.collection, ref.key);
			}
		}
	};

	return {
		record,
		supersede: (collection, stored) => {
			superseded.add(identityOf(collection, stored));
		},
		locate,
		warm,
		get,
		forget: () => {
			found.clear();
		},
		target: (ref) => found.get(slotOf(ref)),
		located: (it) => seen.has(identityOf(it.slug, it)),
		keysIn: (collection) => [...(written.get(collection) ?? [])],
		touched: (collection) => written.has(collection),
	};
};

/**
 * Explains a ref that never resolved, naming the keys that do exist.
 *
 * A seed that never wrote to the collection at all is the much more common
 * mistake, so it gets its own sentence.
 *
 * @param ref The ref that could not be resolved.
 * @param store The run's index.
 */
export const describeUnresolved = (
	ref: DummyRef,
	store: DummyIndexStore,
): string => {
	if (!store.touched(ref.collection)) {
		return (
			`${describeRef(ref)}\n` +
			`      no seed wrote to "${ref.collection}", and the database has no ` +
			"document with that key"
		);
	}

	/* Three is enough to recognise a typo without printing a collection. */
	const known = store.keysIn(ref.collection);
	const listed = known.slice(0, 3).join(", ");
	const rest = known.length > 3 ? `, and ${String(known.length - 3)} more` : "";

	return (
		`${describeRef(ref)}\n` + `      "${ref.collection}" has: ${listed}${rest}`
	);
};
