import path from "node:path";
import { hasDraftsEnabled } from "payload/shared";

import { fail } from "./errors.js";
import { isDummyRef } from "./ref.js";
import { selectSeeds } from "./select-seeds.js";
import { isPlainObject } from "./walk.js";

import type { DummyLocalization } from "./localized.js";
import type { DummyReporter } from "./reporter.js";
import type { DummyNaturalKeys, DummyRunOptions, DummySeed } from "./types.js";
import type {
	CollectionSlug,
	GlobalSlug,
	Payload,
	SanitizedCollectionConfig,
	Where,
} from "payload";

/** The field that identifies a collection's documents, or several of them. */
type NaturalKey = string | readonly string[];

export interface NormalizedOptions {
	payload: Payload;
	/** In run order, narrowed by `only`. */
	seeds: readonly DummySeed[];
	/** Whether seeds were left out, so what they declare is not known. */
	partial: boolean;
	/** Answers a collection's natural key, deriving it the first time. */
	keyFor: (collection: CollectionSlug) => NaturalKey;
	/**
	 * A natural key's value as one string that does not depend on ids. Refuses
	 * one that does not carry exactly the collection's key fields.
	 */
	identify: (collection: CollectionSlug, key: unknown) => string;
	/** Whether a write to this collection needs `_status` and `draft: false`. */
	collectionHasDrafts: (collection: CollectionSlug) => boolean;
	globalHasDrafts: (slug: GlobalSlug) => boolean;
	/** Whether a collection holds accounts, so one can be the `user` of a write. */
	isAuth: (collection: CollectionSlug) => boolean;
	/** Whether a collection stores uploads, so a file is accepted. */
	isUpload: (collection: CollectionSlug) => boolean;
	/** The `filename` values Payload may store an upload of this basename under. */
	uploadFilenames: (collection: CollectionSlug, basename: string) => string[];
	/**
	 * The query that finds a document by its natural key value, which is a value
	 * per field where the key has several.
	 */
	keyWhere: (
		collection: CollectionSlug,
		key: NaturalKey,
		value: unknown,
	) => Where;
	/** The configured locales, undefined when localization is off. */
	localization: DummyLocalization | undefined;
	resetCollections: readonly CollectionSlug[];
	fresh: boolean;
	/** Whether documents the seed does not own are written. Set by `fresh` too. */
	force: boolean;
	prune: boolean;
	/** Whether the run only reports what it would do. */
	plan: boolean;
	reporter: DummyReporter;
}

/*
 * A collection's natural key, from the one field it marks unique. Read from
 * `flattenedFields`, so a unique field hoisted out of a tab or a row counts.
 * An auth collection needs no special case: Payload already marks its `email`
 * unique. Two candidates is an error rather than a guess, because the wrong key
 * upserts the wrong document.
 */
const deriveKey = (
	collection: SanitizedCollectionConfig,
	override: NaturalKey | undefined,
	/* Every upload has a `filename`, whether or not Payload marks it unique. */
	isUpload: boolean,
): NaturalKey => {
	if (override !== undefined) {
		return override.length > 0
			? override
			: fail(
					`naturalKeys names no field for "${collection.slug}". Name the field, ` +
						"or the fields, that identify a document.",
				);
	}

	const names = collection.flattenedFields.flatMap((field) =>
		"unique" in field && field.unique && "name" in field && field.name !== "id"
			? [field.name]
			: [],
	);
	const only = names[0];

	if (names.length === 1 && only !== undefined) {
		return only;
	}

	if (names.length > 1) {
		return fail(
			`Collection "${collection.slug}" has more than one unique field ` +
				`(${names.join(", ")}), so the natural key is ambiguous. Name one in ` +
				"naturalKeys.",
		);
	}

	return isUpload
		? "filename"
		: fail(
				`Collection "${collection.slug}" has no unique field, so a seed ` +
					"cannot identify its documents across runs. Name one in " +
					"naturalKeys, and index it so the lookup stays cheap.",
			);
};

/*
 * Payload 4 keeps the uploaded file in an `original` group and, unless a
 * transform writes a separate main file, stores it as `<stem>-original<ext>`.
 * Payload 3 stores the basename as is.
 */
const storedFilenames = (
	collection: SanitizedCollectionConfig,
	basename: string,
): string[] => {
	const keepsOriginal = collection.fields.some(
		(field) => "name" in field && field.name === "original",
	);

	if (!keepsOriginal) {
		return [basename];
	}

	const extension = path.extname(basename);
	const stem = basename.slice(0, basename.length - extension.length);

	return [basename, `${stem}-original${extension}`];
};

/**
 * Resolves a run's options, reading from the sanitized config whatever the
 * config already states.
 *
 * Only the genuinely ambiguous cases stay configuration: a collection's natural
 * key where it cannot be derived, and the reset order, which the seeds do not
 * describe because they are not collections.
 *
 * @param options What the caller passed to the runner.
 */
export const normalizeOptions = (
	options: DummyRunOptions,
): NormalizedOptions => {
	const { payload } = options;
	const overrides: DummyNaturalKeys = options.naturalKeys ?? {};
	const keys = new Map<string, NaturalKey>();
	const { localization } = payload.config;

	const collectionConfig = (
		collection: CollectionSlug,
	): SanitizedCollectionConfig => {
		const found = payload.config.collections.find(
			(it) => it.slug === collection,
		);

		return (
			found ??
			fail(
				`There is no collection "${collection}". Collections: ` +
					`${payload.config.collections.map((it) => it.slug).join(", ")}.`,
			)
		);
	};

	const isUpload = (collection: CollectionSlug): boolean =>
		Boolean(collectionConfig(collection).upload);

	const keyFor = (collection: CollectionSlug): NaturalKey => {
		const key =
			keys.get(collection) ??
			deriveKey(
				collectionConfig(collection),
				overrides[collection],
				isUpload(collection),
			);

		keys.set(collection, key);

		return key;
	};

	const identify: NormalizedOptions["identify"] = (collection, key) => {
		const fields = keyFor(collection);

		if (typeof fields === "string") {
			return isPlainObject(key)
				? fail(
						`${collection}: the natural key is the one field "${fields}", so ` +
							"name the document by that value instead of by several fields.",
					)
				: String(key);
		}

		const parts = isPlainObject(key) ? key : {};
		const missing = fields.filter((field) => parts[field] === undefined);
		const unknown = Object.keys(parts).filter((it) => !fields.includes(it));

		if (missing.length > 0 || unknown.length > 0) {
			fail(
				`${collection}: the natural key is made of ${fields.join(", ")}.` +
					(missing.length > 0 ? ` Missing: ${missing.join(", ")}.` : "") +
					(unknown.length > 0 ? ` Unknown: ${unknown.join(", ")}.` : ""),
			);
		}

		return JSON.stringify(
			fields.map((field) => {
				const part = parts[field];

				return isDummyRef(part)
					? [part.collection, identify(part.collection, part.key)]
					: part;
			}),
		);
	};

	const narrowed = options.only !== undefined && options.only.length > 0;

	if (options.prune === true && narrowed) {
		fail(
			"prune cannot be combined with only: the seeds left out may declare " +
				"the documents it would delete. Run every seed to prune.",
		);
	}

	if (options.plan === true && options.fresh === true) {
		fail(
			"plan cannot be combined with fresh: a plan decides from the stored " +
				"state, which a fresh run empties first. Plan without fresh.",
		);
	}

	return {
		payload,
		seeds: selectSeeds(options.seeds, options.only),
		/* Derived lazily, so an ambiguous collection a seed never touches is fine. */
		keyFor,
		identify,
		collectionHasDrafts: (collection) =>
			hasDraftsEnabled(collectionConfig(collection)),
		globalHasDrafts: (slug) => {
			const found = payload.config.globals.find((it) => it.slug === slug);

			return found ? hasDraftsEnabled(found) : false;
		},
		isAuth: (collection) => Boolean(collectionConfig(collection).auth),
		isUpload,
		uploadFilenames: (collection, basename) =>
			storedFilenames(collectionConfig(collection), basename),
		keyWhere: (collection, key, value) => {
			const config = collectionConfig(collection);

			if (typeof key !== "string") {
				const parts = value as Record<string, unknown>;

				return {
					and: key.map((field) => ({
						[field]:
							parts[field] === null
								? { exists: false }
								: { equals: parts[field] },
					})),
				};
			}

			return key === "filename" &&
				Boolean(config.upload) &&
				typeof value === "string"
				? { filename: { in: storedFilenames(config, value) } }
				: { [key]: { equals: value } };
		},
		localization: localization
			? {
					defaultLocale: localization.defaultLocale,
					localeCodes: localization.localeCodes,
				}
			: undefined,
		resetCollections: options.resetCollections ?? [],
		partial: narrowed,
		fresh: options.fresh ?? false,
		force: (options.force ?? false) || (options.fresh ?? false),
		prune: options.prune ?? false,
		plan: options.plan ?? false,
		reporter: options.reporter ?? {},
	};
};
