import type {
	DummyCallContext,
	DummyData,
	DummyDocData,
	DummyDocOptions,
	DummyEntry,
	DummyFile,
	DummyGlobalData,
	DummyLocalizedData,
} from "./types.js";
import type {
	CollectionSlug,
	GlobalSlug,
	RequiredDataFromCollectionSlug,
} from "payload";

/**
 * Upserts a document by its natural key.
 *
 * A ref naming something not yet written is pruned from this write, and the
 * whole entry is replayed once every seed has run.
 *
 * @param collection The collection to write to.
 * @param data The document's data, plain or from `localized`.
 * @param options When to leave an existing document alone, and who writes it.
 */
export const doc = <TSlug extends CollectionSlug>(
	collection: TSlug,
	data: DummyDocData<TSlug> | DummyLocalizedData<DummyDocData<TSlug>>,
	options?: DummyDocOptions,
): DummyEntry => ({ type: "doc", slug: collection, data, options });

type DummyUploadData<TSlug extends CollectionSlug> = DummyData<
	Partial<RequiredDataFromCollectionSlug<TSlug>>
>;

/**
 * Uploads a file, reusing an existing document for the same basename.
 * The basename is the upload's natural key, so `ref(collection, basename)`
 * addresses it without `data` carrying one.
 *
 * @param collection The upload collection to write to.
 * @param file The path of a local file, or a file from memory.
 * @param data The document's other fields, plain or from `localized`.
 */
export const upload = <TSlug extends CollectionSlug>(
	collection: TSlug,
	file: DummyFile | string,
	data?: DummyUploadData<TSlug> | DummyLocalizedData<DummyUploadData<TSlug>>,
): DummyEntry => ({ type: "upload", slug: collection, file, data });

/**
 * Writes a global.
 *
 * @param slug The global to write.
 * @param data The global's data, plain or from `localized`.
 */
export const global = <TSlug extends GlobalSlug>(
	slug: TSlug,
	data: DummyGlobalData<TSlug> | DummyLocalizedData<DummyGlobalData<TSlug>>,
): DummyEntry => ({ type: "global", slug, data });

/**
 * Runs the app's own code between two writes. It runs on every seed run, so it
 * has to check for itself whether there is anything left to do.
 *
 * @param name How a plan and an error name it.
 * @param run The code, handed the Payload instance and an id lookup.
 */
export const call = (
	name: string,
	run: (ctx: DummyCallContext) => Promise<void>,
): DummyEntry => ({ type: "call", name, run });
