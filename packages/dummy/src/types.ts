import type { DummyReporter } from "./reporter.js";
import type {
	CollectionSlug,
	DataFromCollectionSlug,
	DataFromGlobalSlug,
	GlobalSlug,
	Payload,
	RequiredDataFromCollectionSlug,
	TypedLocale,
} from "payload";

/**
 * A document's id.
 *
 * SQLite and Postgres number their rows, Mongo strings them, so an id is
 * substituted as Payload stored it. Coercing it would make a relationship fail
 * validation against a numeric primary key.
 */
export type DummyDocumentId = number | string;

/**
 * What identifies a document across runs: the value of its natural key field,
 * or a value per field where `naturalKeys` names several.
 */
export type DummyKey =
	| string
	| {
			readonly [field: string]: DummyRef | boolean | number | string | null;
	  };

/**
 * A document addressed by its natural key rather than its id. Built by
 * {@link dummyRef} or {@link dummyPolyRef} and substituted at write time, so a
 * data file can name a document before it exists.
 */
export interface DummyRef {
	/** `"polymorphic"` resolves to `{ relationTo, value }` instead of a bare id. */
	readonly __dummyRef: "id" | "polymorphic";
	readonly collection: CollectionSlug;
	readonly key: DummyKey;
}

/** A document or global as the Local API answers it at depth 0. */
export interface DummyStored {
	/** Absent for a global. */
	id?: DummyDocumentId | undefined;
	createdAt?: string | undefined;
	updatedAt?: string | undefined;
	deletedAt?: string | null | undefined;
	[field: string]: unknown;
}

/** What the seed knows about one document or global it wrote. */
export interface DummyRecord {
	slug: string;
	/** The natural key as the seed declares it, or the global's slug. */
	key: string;
	/** Absent for a global. */
	id?: DummyDocumentId | undefined;
	/** Tells a recreated document with a reused id from the original. */
	createdAt?: string | undefined;
	/** `updatedAt` after the last write of a seed run. */
	savedAt?: string | undefined;
	/** Hash of the stored content, where a save may leave `updatedAt` as it was. */
	content?: string | undefined;
	/** Hash of the data, locales and file the seed passed, refs resolved. */
	input: string;
	/** Uploads: hash of the file last sent. */
	file?: string | undefined;
	/** Hashes of the calls that are not finished, refs by name. */
	pending?: readonly string[] | undefined;
}

/**
 * A collection's or global's data with a {@link DummyRef} admitted wherever a
 * value sits, which is what lets a ref typecheck inside a block, an array row
 * or a rich text link node.
 *
 * A ref is admitted at every leaf rather than only at relationships: in the
 * generated types a relationship id and a text field are both `string`, so
 * there is no type-level signal to discriminate on.
 */
export type DummyData<T> = T extends DummyRef
	? T
	: T extends (...args: never[]) => unknown
		? T
		: T extends Date
			? Date | DummyRef
			: T extends (infer TItem)[]
				? DummyData<TItem>[] | DummyRef
				: T extends object
					? { [K in keyof T]: DummyData<T[K]> } | DummyRef
					: DummyRef | T;

/** A collection document's data as a seed writes it. */
export type DummyDocData<TSlug extends CollectionSlug> = DummyData<
	RequiredDataFromCollectionSlug<TSlug>
>;

/** A global's data as a seed writes it. */
export type DummyGlobalData<TSlug extends GlobalSlug> = DummyData<
	Omit<DataFromGlobalSlug<TSlug>, "id">
>;

/**
 * A locale a seed can write.
 *
 * `TypedLocale` admits `null` until the generated types augment it, which is
 * not a usable record key, so the null is dropped. In an app with generated
 * types this still narrows to that app's locales.
 */
export type DummyLocale = Extract<TypedLocale, string>;

/**
 * Picks the value for the locale being built, falling back to the default
 * locale's where it is missing or null. Handed to {@link dummyLocalized}.
 */
export type DummyTranslate = <V>(values: Partial<Record<DummyLocale, V>>) => V;

/**
 * Data built once per configured locale. Built by {@link dummyLocalized} and
 * expanded by the writer into the default locale's data and the overrides.
 */
export interface DummyLocalizedData<T> {
	readonly __dummyLocalized: (t: DummyTranslate) => T;
}

/**
 * The field, or the combination of fields, that identifies a seeded document
 * across runs, per collection.
 *
 * Only needed where it cannot be derived: a collection with no unique field, or
 * with more than one.
 */
export type DummyNaturalKeys = {
	[K in CollectionSlug]?:
		| (keyof RequiredDataFromCollectionSlug<K> & string)
		| readonly (keyof RequiredDataFromCollectionSlug<K> & string)[];
};

/**
 * Augmented by an app with the type of its {@link DummyNaturalKeys}, so that
 * every key is checked against them.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- filled by declaration merging
export interface DummyRegister {}

type Scalar<T> = Extract<T, boolean | number | string | null>;

/**
 * The key of a collection's documents under `TKeys`. Any {@link DummyKey} where
 * nothing is registered, or where an annotation widened what is.
 */
export type DummyKeyUnder<
	TKeys,
	TSlug extends CollectionSlug,
> = DummyNaturalKeys extends TKeys
	? DummyKey
	: TSlug extends keyof TKeys
		? TKeys[TSlug] extends readonly (infer TField)[]
			? {
					readonly [
						K in keyof RequiredDataFromCollectionSlug<TSlug> & TField
					]-?:
						| DummyRef
						| Scalar<RequiredDataFromCollectionSlug<TSlug>[K]>
						| (undefined extends RequiredDataFromCollectionSlug<TSlug>[K]
								? null
								: never);
				}
			: TKeys[TSlug] extends string
				? string
				: DummyKey
		: string;

/** The key that names a document of a collection, as {@link DummyRegister} types it. */
export type DummyKeyOf<TSlug extends CollectionSlug> = DummyKeyUnder<
	DummyRegister extends { naturalKeys: infer TKeys } ? TKeys : unknown,
	TSlug
>;

export interface DummyDocOptions<TSlug extends CollectionSlug> {
	/**
	 * Leaves an existing document alone and only creates a missing one, such as
	 * a placeholder. A created document with forward refs is still completed by
	 * the replay.
	 */
	keepIfExists?: boolean | undefined;
	/**
	 * Names a field that, once it carries a value, means an editor has authored
	 * this document and the seed leaves it alone.
	 */
	keepIfSet?:
		(keyof RequiredDataFromCollectionSlug<TSlug> & string) | undefined;
	/**
	 * Written after the default locale, as a partial over it. Each pass carries
	 * the stored row ids, so a localized array keeps the other locales' rows.
	 *
	 * An array in an override must have the same length and order as the
	 * default locale's, because position is the only correspondence available.
	 */
	locales?:
		| Partial<
				Record<
					DummyLocale,
					DummyData<Partial<RequiredDataFromCollectionSlug<TSlug>>>
				>
		  >
		| undefined;
}

export interface DummyGlobalOptions<TSlug extends GlobalSlug> {
	/**
	 * Names a field that, once it carries a value, means an editor has authored
	 * this global and the seed leaves it alone.
	 */
	keepIfSet?: (keyof DataFromGlobalSlug<TSlug> & string) | undefined;
	locales?:
		| Partial<
				Record<DummyLocale, DummyData<Partial<DataFromGlobalSlug<TSlug>>>>
		  >
		| undefined;
}

/** One write a seed declares, built by a {@link DummyEntriesContext}. */
export interface DummyEntry {
	readonly write: "doc" | "global" | "upload";
	/** The collection or global, then whatever else the call was given. */
	readonly args: readonly [slug: string, ...rest: unknown[]];
}

/** {@link dummyPolyRef}, from a collection and a key or from another ref. */
export interface DummyPolyRef {
	(ref: DummyRef): DummyRef;
	/* Last, because `Parameters` reads the last overload. */
	<TSlug extends CollectionSlug>(
		collection: TSlug,
		key: DummyKeyOf<TSlug>,
	): DummyRef;
}

/** The writes a seed can make, which only differ in what they answer. */
interface DummyWrites<TDocument, TGlobal> {
	/**
	 * Upserts a document by its natural key.
	 *
	 * A ref naming something not yet written is pruned from this write, and the
	 * whole call is replayed once every seed has run.
	 */
	doc: <TSlug extends CollectionSlug>(
		collection: TSlug,
		data: DummyDocData<TSlug> | DummyLocalizedData<DummyDocData<TSlug>>,
		options?: DummyDocOptions<TSlug>,
	) => TDocument;
	/**
	 * Uploads a local file, reusing an existing document for the same basename.
	 * The basename is the upload's natural key, so `ref(collection, basename)`
	 * addresses it without `data` carrying one.
	 */
	upload: <TSlug extends CollectionSlug>(
		collection: TSlug,
		filePath: string,
		data?: DummyData<Partial<RequiredDataFromCollectionSlug<TSlug>>>,
	) => TDocument;
	/** Writes a global, unless `keepIfSet` says an editor has claimed it. */
	global: <TSlug extends GlobalSlug>(
		slug: TSlug,
		data: DummyGlobalData<TSlug> | DummyLocalizedData<DummyGlobalData<TSlug>>,
		options?: DummyGlobalOptions<TSlug>,
	) => TGlobal;
	/** {@link dummyRef}, so a seed does not have to import it. */
	ref: <TSlug extends CollectionSlug>(
		collection: TSlug,
		key: DummyKeyOf<TSlug>,
	) => DummyRef;
	/** {@link dummyPolyRef}, for a polymorphic relationship or a link node. */
	polyRef: DummyPolyRef;
	/** {@link dummyLocalized}, for data written once per locale. */
	localized: <T>(build: (t: DummyTranslate) => T) => DummyLocalizedData<T>;
}

/**
 * What a seed's `run` is handed. Every write goes through it, and answers the
 * document's id.
 */
export interface DummyContext extends DummyWrites<
	Promise<DummyDocumentId>,
	Promise<void>
> {
	/**
	 * The id of the document with a natural key, from this run or the database,
	 * or undefined where there is none yet.
	 */
	lookup: <TSlug extends CollectionSlug>(
		collection: TSlug,
		key: DummyKeyOf<TSlug>,
	) => Promise<DummyDocumentId | undefined>;
	/** Like `lookup`, but fails where there is no such document yet. */
	id: <TSlug extends CollectionSlug>(
		collection: TSlug,
		key: DummyKeyOf<TSlug>,
	) => Promise<DataFromCollectionSlug<TSlug>["id"]>;
	/** The escape hatch for an operation the writer does not cover. */
	payload: Payload;
}

/**
 * What a seed's `entries` is handed. It takes the same arguments as
 * {@link DummyContext} but writes nothing: the runner does, with what
 * `entries` returned.
 */
export type DummyEntriesContext = DummyWrites<DummyEntry, DummyEntry>;

/**
 * One unit of seeding. `id` is how other seeds name it and how `--only`
 * selects it; `dependsOn` only orders the run, a ref does not need an edge.
 */
export type DummySeed = {
	id: string;
	dependsOn?: readonly string[] | undefined;
} & (
	| {
			/** Writes as it goes, for a seed that needs ids or raw Payload calls. */
			run: (ctx: DummyContext) => Promise<void>;
			entries?: undefined;
	  }
	| {
			/**
			 * Answers what the seed writes, in order. Called before the first write
			 * of the run, which is what lets `plan` show the outcome.
			 */
			entries: (
				d: DummyEntriesContext,
			) => Promise<readonly DummyEntry[]> | readonly DummyEntry[];
			run?: undefined;
	  }
);

export interface DummyRunOptions {
	payload: Payload;
	seeds: readonly DummySeed[];
	/** Overrides the key derived from a collection's unique fields. */
	naturalKeys?: DummyNaturalKeys | undefined;
	/** Emptied before the first seed when `fresh`, in reverse dependency order. */
	resetCollections?: readonly CollectionSlug[] | undefined;
	fresh?: boolean | undefined;
	/**
	 * Writes documents and globals the seed does not own, and sends the files of
	 * uploads again. A document's keep options still apply. Implied by `fresh`.
	 */
	force?: boolean | undefined;
	/**
	 * Deletes documents an earlier run wrote that no seed declares any more and
	 * nobody has saved since. Links from other documents to a deleted one become
	 * empty.
	 *
	 * A `ctx.doc` behind a condition counts as undeclared when the condition is
	 * false. Refused together with `only`, because the seeds that did not run may
	 * declare more.
	 */
	prune?: boolean | undefined;
	/**
	 * Reports what a run would do and writes nothing. Covers seeds with
	 * `entries`; one with `run` is named in a warning, and undeclared documents
	 * are then left out, because what it declares is not known. The result
	 * counts what the run would do.
	 *
	 * Decides from the stored state alone. Validation, hooks and the row counts
	 * of locales show only in a run. Refused together with `fresh`.
	 */
	plan?: boolean | undefined;
	/** Runs only these seeds, without pulling in their dependencies. */
	only?: readonly string[] | undefined;
	reporter?: DummyReporter | undefined;
}

export interface DummyWriteTally {
	created: number;
	updated: number;
	/** Already in line with the seed, so nothing was written. */
	unchanged: number;
	skipped: number;
	deleted: number;
}

export interface DummyRunResult {
	durationMs: number;
	/** In the order they ran. */
	seeds: readonly string[];
	writes: ReadonlyMap<string, DummyWriteTally>;
	/** Documents whose refs pointed forward and were completed by the replay. */
	replayed: number;
}
