import type { DummyReporter } from "./reporter.js";
import type {
	CollectionSlug,
	DataFromCollectionSlug,
	DataFromGlobalSlug,
	File,
	GlobalSlug,
	Payload,
	RequestContext,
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
 * {@link ref} or {@link polyRef} and substituted at write time, so a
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
	/** Hashes of the entries that are not finished, refs by name. */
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
 * locale's where it is missing or null. Handed to {@link localized}.
 */
export type DummyTranslate = <V>(values: Partial<Record<DummyLocale, V>>) => V;

/**
 * Data built once per configured locale. Built by {@link localized} and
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

export interface DummyDocOptions {
	/**
	 * Leaves an existing document alone and only creates a missing one, such as
	 * a placeholder. A created document with forward refs is still completed by
	 * the replay.
	 */
	keepIfExists?: boolean | undefined;
	/** Whom hooks see as `req.user`. Access control stays off. */
	user?: DummyRef | undefined;
	/** Added to the request context of the write, next to `dummy: true`. */
	context?: RequestContext | undefined;
}

/** What the function of a `call` entry is handed. */
export interface DummyCallContext {
	payload: Payload;
	/**
	 * The id of the document with a natural key, from this run or the database.
	 * Fails where there is no such document yet.
	 */
	id: <TSlug extends CollectionSlug>(
		collection: TSlug,
		key: DummyKeyOf<TSlug>,
	) => Promise<DataFromCollectionSlug<TSlug>["id"]>;
}

/** A file from memory. `name` identifies the upload, as a path's basename does. */
export type DummyFile = Pick<File, "data" | "mimetype" | "name">;

/** One step of a seed, built by `doc`, `upload`, `global` or `call`. */
export type DummyEntry =
	| {
			readonly type: "call";
			readonly name: string;
			readonly run: (ctx: DummyCallContext) => Promise<void>;
	  }
	| {
			readonly type: "doc";
			readonly slug: CollectionSlug;
			readonly data: unknown;
			readonly options?: DummyDocOptions | undefined;
	  }
	| {
			readonly type: "global";
			readonly slug: GlobalSlug;
			readonly data: unknown;
	  }
	| {
			readonly type: "upload";
			readonly slug: CollectionSlug;
			readonly file: DummyFile | string;
			readonly data?: unknown;
	  };

/** {@link polyRef}, from a collection and a key or from another ref. */
export interface DummyPolyRef {
	(ref: DummyRef): DummyRef;
	/* Last, because `Parameters` reads the last overload. */
	<TSlug extends CollectionSlug>(
		collection: TSlug,
		key: DummyKeyOf<TSlug>,
	): DummyRef;
}

/** A list of entries. `id` is how `--only` and the messages name it. */
export interface DummySeed {
	id: string;
	/**
	 * Answers what the seed writes, in order. Called before the first write of
	 * the run, so a plan can show the outcome.
	 */
	entries: () => Promise<readonly DummyEntry[]> | readonly DummyEntry[];
}

export interface DummyRunOptions {
	payload: Payload;
	/** Written in this order. */
	seeds: readonly DummySeed[];
	/** Overrides the key derived from a collection's unique fields. */
	naturalKeys?: DummyNaturalKeys | undefined;
	/** Emptied before the first seed when `fresh`, in this order. */
	resetCollections?: readonly CollectionSlug[] | undefined;
	fresh?: boolean | undefined;
	/**
	 * Writes documents and globals the seed does not own, and sends the files of
	 * uploads again. `keepIfExists` still applies. Implied by `fresh`.
	 */
	force?: boolean | undefined;
	/**
	 * Deletes documents an earlier run wrote that no seed declares any more and
	 * nobody has saved since. Links from other documents to a deleted one become
	 * empty.
	 *
	 * An entry behind a condition counts as undeclared when the condition is
	 * false. Refused together with `only`, because the seeds that did not run may
	 * declare more.
	 */
	prune?: boolean | undefined;
	/**
	 * Reports what a run would do and writes nothing. A `call` is named but not
	 * run, so what its code would write is missing. The result counts what the
	 * run would do.
	 *
	 * Decides from the stored state alone. Validation, hooks and the row counts
	 * of locales show only in a run. A ref that stays open is a warning, because
	 * a hook or a call may write its target. What the plan counts and deletes is
	 * provisional then. Refused together with `fresh`.
	 */
	plan?: boolean | undefined;
	/** Runs only these seeds. A ref to another seed's document needs it stored. */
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
