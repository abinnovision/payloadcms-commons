import path from "node:path";

import { dummyContext } from "./context.js";
import { decide } from "./decide.js";
import {
	DummyNamedError,
	decorate,
	describeError,
	errorPaths,
	fail,
} from "./errors.js";
import { hash, hashFile } from "./hash.js";
import { plannedId } from "./index-store.js";
import { readStored } from "./ledger.js";
import { published, writeDocLocales, writeGlobalLocales } from "./locales.js";
import { expandLocalized } from "./localized.js";
import { describeRef, isDummyRef } from "./ref.js";
import { applyRefs, collectRefs } from "./resolve.js";

import type { DummyIndexStore } from "./index-store.js";
import type { DummyLedger } from "./ledger.js";
import type { NormalizedOptions } from "./options.js";
import type { DummyWriteEvent } from "./reporter.js";
import type {
	DummyDocumentId,
	DummyRecord,
	DummyRef,
	DummyStored,
	DummyWriteTally,
} from "./types.js";
import type { CollectionSlug } from "payload";

/** A call kept so the runner can complete it once its refs resolve. */
export interface PendingWrite {
	seedId: string;
	/** How the document reads in a message, such as `pages "/about"`. */
	subject: string;
	/** The refs that were open when the call was queued. */
	refs: readonly DummyRef[];
	/** Repeats the call without its keep options. */
	replay: () => Promise<unknown>;
}

export interface DummyWriter {
	doc: (
		collection: CollectionSlug,
		data: unknown,
		options?: {
			locales?: Record<string, unknown> | undefined;
			keepIfExists?: boolean | undefined;
			keepIfSet?: string | undefined;
		},
	) => Promise<DummyDocumentId>;
	upload: (
		collection: CollectionSlug,
		filePath: string,
		data?: unknown,
	) => Promise<DummyDocumentId>;
	global: (
		slug: string,
		data: unknown,
		options?: {
			keepIfSet?: string | undefined;
			locales?: Record<string, unknown> | undefined;
		},
	) => Promise<void>;
	reset: (collections: readonly CollectionSlug[]) => Promise<void>;
	/** Deletes or reports what an earlier run wrote and this one did not name. */
	undeclared: () => Promise<void>;
	/** Clears or reports calls an earlier run left unfinished and that changed. */
	unfinished: () => Promise<void>;
}

export interface WriterDeps {
	options: NormalizedOptions;
	store: DummyIndexStore;
	ledger: DummyLedger;
	tally: Map<string, DummyWriteTally>;
	pending: PendingWrite[];
	/** When the run started, in milliseconds. */
	startedAt: number;
	/** Which seed is running, for the pending queue and the error messages. */
	seedId: () => string;
	/** True while the runner is replaying, so a write is not queued twice. */
	replaying: () => boolean;
}

/** One `doc`, `upload` or `global` call, as the shared write path takes it. */
interface Call {
	kind: DummyWriteEvent["kind"];
	slug: string;
	/** The natural key as one string, or the global's slug. */
	key: string;
	subject: string;
	data: unknown;
	locales?: Record<string, unknown> | undefined;
	/** Uploads: hash of the local file. */
	file?: string | undefined;
	drafts: boolean;
	keepIfExists?: boolean | undefined;
	keepIfSet?: string | undefined;
	locate: () => Promise<DummyStored | undefined>;
	/** Creates the document, or updates the stored one. */
	save: (
		data: unknown,
		stored: DummyStored | undefined,
		record: DummyRecord | undefined,
	) => Promise<DummyStored>;
	saveLocales?: (
		locales: Record<string, unknown>,
		saved: DummyStored,
	) => Promise<DummyStored | undefined>;
	replay: () => Promise<unknown>;
}

const emptyTally = (): DummyWriteTally => ({
	created: 0,
	updated: 0,
	unchanged: 0,
	skipped: 0,
	deleted: 0,
});

/** Whether a keep option of the call leaves the stored document alone. */
const isKept = (
	{ keepIfExists, keepIfSet }: Call,
	stored: DummyStored | undefined,
): boolean =>
	keepIfExists === true ||
	(keepIfSet !== undefined && Boolean(stored?.[keepIfSet]));

/*
 * What a plan takes a write to answer. The calls that follow read from it which
 * document it is and the fields their keep options name.
 */
const foresee = (
	{ kind, key }: Call,
	body: DummyStored,
	stored: DummyStored | undefined,
): DummyStored => ({
	...stored,
	...body,
	id: kind === "global" ? undefined : (stored?.id ?? plannedId(key)),
	createdAt: body.createdAt
		? new Date(body.createdAt).toISOString()
		: stored?.createdAt,
});

/* A date in the future is one a person or an import has set. */
const createdSince = (
	startedAt: number,
	stored: DummyStored | undefined,
): boolean => {
	const createdAt = Date.parse(stored?.createdAt ?? "");

	return createdAt > startedAt && createdAt <= Date.now();
};

/** How a record's document reads in a message, the same as its calls do. */
const subjectOf = ({ slug, key, id }: DummyRecord): string =>
	id === undefined ? `global "${slug}"` : `${slug} "${key}"`;

/**
 * Creates the run's write layer.
 *
 * Every write goes through here so that natural keys, ownership, publishing,
 * access override, ref resolution and error context are handled once instead of
 * per seed. `overrideAccess` is set and `depth` is 0 on every operation: a seed
 * runs as the system and never needs populated relationships back.
 *
 * Writes go through Payload's hooks and validation deliberately, so a seed
 * cannot produce a document the frontend is unable to render.
 *
 * @param deps The run's options, index, ledger, tally and pending queue.
 */
export const createWriter = (deps: WriterDeps): DummyWriter => {
	const { options, store, ledger, tally, pending } = deps;
	const { payload, reporter } = options;
	const warnedUploads = new Set<string>();
	/* The subjects this run wrote and the ones it left alone. */
	const written = new Set<string>();
	const kept = new Set<string>();
	/* By subject, what a plan did not store and a later call would read back. */
	const foreseen = new Map<string, DummyStored>();

	const report = (event: DummyWriteEvent): void => {
		if (options.plan) {
			reporter.planned?.(event);
		} else {
			reporter.wrote?.(event);
		}
	};

	const count = (slug: string, kind: keyof DummyWriteTally, by = 1): void => {
		const current = tally.get(slug) ?? emptyTally();

		tally.set(slug, { ...current, [kind]: current[kind] + by });
	};

	/* Names the ref behind a required field that was left out of the write. */
	const refuse = (
		subject: string,
		error: unknown,
		pruned: readonly DummyRef[],
	): never => {
		if (error instanceof DummyNamedError) {
			throw error;
		}

		const paths = errorPaths(error);
		const culprit =
			pruned.find((ref) => paths.some((it) => it.includes(ref.collection))) ??
			pruned[0];

		if (culprit === undefined || paths.length === 0) {
			return decorate(subject, error);
		}

		return decorate(
			subject,
			error,
			`${describeError(error)}. Its ref ${describeRef(culprit)} is not ` +
				`written yet, so the field was left out of this write. Either ` +
				`add dependsOn: ["${culprit.collection}"] to seed ` +
				`"${deps.seedId()}", or make the field optional.`,
		);
	};

	/* The one path every call takes: resolve, decide, write, remember. */
	const write = async (call: Call): Promise<DummyStored> => {
		const { kind, slug, key, subject, data, locales, file } = call;
		const refs = collectRefs([data, locales]);

		await store.warm(refs);

		const open = refs.filter((ref) => store.get(ref) === undefined);
		const applied = applyRefs(data, store.get);
		const content = { data, locales, file };
		const name = hash(content);
		const input = hash(content, store.target);
		const event = { kind, slug, key };

		const index = ({ id, createdAt }: DummyStored): void => {
			if (id !== undefined) {
				store.record(slug, key, id, createdAt);
			}
		};

		try {
			const stored = foreseen.get(subject) ?? (await call.locate());
			const record = stored && (await ledger.claim(slug, key, stored));
			const owned = record !== undefined && ledger.owns(record);
			const decision = decide({
				stored,
				record,
				owned,
				kept: isKept(call, stored),
				force: options.force,
				createdInRun: createdSince(deps.startedAt, stored),
				input,
				call: name,
			});

			if (stored && decision.action === "unchanged") {
				index(stored);
				count(slug, "unchanged");
				report({ ...event, action: "unchanged" });

				return stored;
			}

			if (stored && decision.action === "keep") {
				index(stored);
				kept.add(subject);
				count(slug, "skipped");
				report({
					...event,
					action: "skipped",
					reason: decision.reason,
				});

				return stored;
			}

			/* The replay passes no keep option, so it completes what this creates. */
			if (open.length > 0 && !deps.replaying()) {
				pending.push({
					seedId: deps.seedId(),
					subject,
					refs: open,
					replay: call.replay,
				});
			}

			const remember = async (
				{ id, createdAt, updatedAt }: DummyStored,
				finished: boolean,
			): Promise<void> => {
				const others = record?.pending?.filter((it) => it !== name) ?? [];
				const unfinished = finished ? others : [...others, name];

				await ledger.save({
					slug,
					key,
					id,
					createdAt,
					savedAt: updatedAt,
					input,
					file: file ?? record?.file,
					pending: unfinished.length > 0 ? unfinished : undefined,
				});
			};

			/*
			 * Without a transaction, the row stays when a hook throws after it was
			 * stored. Its record lets the next run complete the call.
			 */
			const rememberLanded = async (): Promise<void> => {
				const landed = await call.locate();

				if (
					landed &&
					(stored === undefined ||
						landed.updatedAt !== stored.updatedAt ||
						/* `updatedAt` may not tell, and one more write does no harm. */
						(owned && record.content !== undefined))
				) {
					await remember(landed, false);
				}
			};

			const translated = Object.keys(locales ?? {}).length > 0;
			const body = published(applied.value, call.drafts);
			const saved = options.plan
				? foresee(call, body as DummyStored, stored)
				: await call
						.save(body, stored, record)
						.catch(async (error: unknown) => {
							/* The error is worth more than a record that cannot be stored. */
							await rememberLanded().catch(() => undefined);

							throw error;
						});
			const action = stored === undefined ? "created" : "updated";

			if (options.plan) {
				foreseen.set(subject, saved);

				if (stored) {
					store.supersede(slug, stored);
				}
			}

			index(saved);
			written.add(subject);
			count(slug, action);

			/*
			 * Before the locale passes, so a call that fails in one leaves a document
			 * the next run knows to be the seed's own and unfinished.
			 */
			await remember(saved, open.length === 0 && !translated);
			report({
				...event,
				action: open.length > 0 && !options.plan ? "deferred" : action,
			});

			/*
			 * An open ref leaves out a row the locales may count on, and the replay
			 * writes them once it is resolved.
			 */
			if (open.length === 0 && translated) {
				const last = options.plan
					? saved
					: await call.saveLocales?.(
							applyRefs(locales ?? {}, store.get).value,
							saved,
						);

				await remember({ ...saved, updatedAt: last?.updatedAt }, true);
			}

			return saved;
		} catch (error) {
			return refuse(subject, error, applied.unresolved);
		}
	};

	/* The key a document's data declares, once every ref in it is written. */
	const declaredKey = async (
		collection: CollectionSlug,
		data: Record<string, unknown>,
	): Promise<unknown> => {
		const fields = options.keyFor(collection);

		if (typeof fields === "string") {
			const value = data[fields];

			if (isDummyRef(value)) {
				fail(
					`${collection}: the natural key "${fields}" carries a ref. The key is ` +
						"how a replay finds the document again, so it cannot be deferred.",
				);
			}

			if (value === undefined || value === null) {
				fail(
					`${collection}: a document has no "${fields}", which is its natural ` +
						"key, so the seed could not find it again on a re-run.",
				);
			}

			return value;
		}

		const key = Object.fromEntries(fields.map((it) => [it, data[it]]));
		const refs = collectRefs(key);

		await store.warm(refs);

		const open = refs.find((ref) => store.get(ref) === undefined);

		/* A seed the plan left out may write the target before this one runs. */
		if (open && options.unplanned.length === 0) {
			fail(
				`${collection}: the natural key carries the ref ${describeRef(open)}, ` +
					"which is not written yet, so the document could not be found again. " +
					`Add dependsOn: ["${open.collection}"] to seed "${deps.seedId()}".`,
			);
		}

		return key;
	};

	const doc: DummyWriter["doc"] = async (collection, input, docOptions) => {
		/* Expanded first, so the queued replay holds plain per-locale data. */
		const { data, locales } = expandLocalized(
			collection,
			input,
			docOptions?.locales,
			options.localization,
		);
		const declared = await declaredKey(
			collection,
			data as Record<string, unknown>,
		);
		const key = options.identify(collection, declared);
		const subject = `${collection} "${key}"`;
		const drafts = options.collectionHasDrafts(collection);
		const saved = await write({
			kind: "collection",
			slug: collection,
			key,
			subject,
			data,
			locales,
			drafts,
			keepIfExists: docOptions?.keepIfExists,
			keepIfSet: docOptions?.keepIfSet,
			locate: () => store.locate(collection, declared),
			save: async (body, stored) => {
				const args = {
					collection,
					data: body as never,
					draft: false,
					depth: 0,
					overrideAccess: true,
					context: dummyContext(),
				} as const;

				return stored?.id === undefined
					? await payload.create(args)
					: await payload.update({ ...args, id: stored.id });
			},
			saveLocales: async (translations, { id }) =>
				await writeDocLocales(
					payload,
					{ collection, id: id as DummyDocumentId, subject, drafts },
					translations,
				),
			replay: () => doc(collection, data, { locales }),
		});

		return saved.id as DummyDocumentId;
	};

	const upload: DummyWriter["upload"] = async (
		collection,
		filePath,
		data = {},
	) => {
		if (!options.isUpload(collection)) {
			fail(
				`Collection "${collection}" has no upload config, so it cannot take ` +
					"a file. Use doc() instead.",
			);
		}

		const filename = path.basename(filePath);
		const subject = `${collection} "${filename}"`;
		/*
		 * Payload derives `filename` from the basename and rewrites it only on a
		 * collision, so matching it is correct for a stock upload collection and
		 * needs no configuration. A collection that rewrites filenames in a hook
		 * names its own field.
		 */
		const key = options.keyFor(collection);

		if (typeof key !== "string") {
			return fail(
				`${collection}: an upload is identified by its file's basename alone, ` +
					"so naturalKeys has to name one field for it.",
			);
		}

		const file = await hashFile(filePath).catch((error: unknown) =>
			decorate(subject, error),
		);
		const saved = await write({
			kind: "upload",
			slug: collection,
			key: filename,
			subject,
			data,
			file,
			drafts: options.collectionHasDrafts(collection),
			locate: () => store.locate(collection, filename),
			save: async (body, stored, record) => {
				const args = {
					collection,
					depth: 0,
					overrideAccess: true,
					context: dummyContext(),
				} as const;
				const keyed: unknown = { ...(body as object), [key]: filename };

				if (stored?.id !== undefined) {
					return await payload.update({
						...args,
						id: stored.id,
						/* Payload names the stored file itself. */
						data: (key === "filename" ? body : keyed) as never,
						...(options.force || file !== record?.file
							? {
									filePath,
									/* Under another name, the wanted one is somebody else's file. */
									overwriteExistingFiles: options
										.uploadFilenames(collection, filename)
										.includes(String(stored["filename"])),
								}
							: {}),
					});
				}

				const created: DummyStored = await payload.create({
					...args,
					data: keyed as never,
					filePath,
				});
				const storedAs = String(created["filename"]);

				if (
					key === "filename" &&
					!options.uploadFilenames(collection, filename).includes(storedAs) &&
					!warnedUploads.has(collection)
				) {
					warnedUploads.add(collection);
					reporter.warned?.({
						message:
							`uploads in "${collection}" are stored under a rewritten ` +
							`filename ("${storedAs}" for "${filename}"), so re-running ` +
							"will create duplicates where the record of this run is " +
							"missing. Add an indexed text field and name it in naturalKeys.",
					});
				}

				return created;
			},
			replay: () => upload(collection, filePath, data),
		});

		return saved.id as DummyDocumentId;
	};

	const global: DummyWriter["global"] = async (slug, input, globalOptions) => {
		const subject = `global "${slug}"`;
		const { data, locales } = expandLocalized(
			subject,
			input,
			globalOptions?.locales,
			options.localization,
		);
		const drafts = options.globalHasDrafts(slug);

		await write({
			kind: "global",
			slug,
			key: slug,
			subject,
			data,
			locales,
			drafts,
			keepIfSet: options.fresh ? undefined : globalOptions?.keepIfSet,
			locate: async () => {
				const stored = await readStored(payload, slug, undefined);

				if (stored === undefined) {
					return undefined;
				}

				/* A keep option asks for the published value in the default locale. */
				const live: DummyStored = await payload.findGlobal({
					slug,
					depth: 0,
					overrideAccess: true,
				});

				return {
					...live,
					id: undefined,
					createdAt: stored.createdAt,
					updatedAt: stored.updatedAt,
				};
			},
			save: async (body) => {
				const { id, ...saved }: DummyStored = await payload.updateGlobal({
					slug,
					data: body as never,
					draft: false,
					depth: 0,
					overrideAccess: true,
					context: dummyContext(),
				});

				void id;

				return saved;
			},
			saveLocales: async (translations) =>
				await writeGlobalLocales(
					payload,
					{ slug, subject, drafts },
					translations,
				),
			replay: () => global(slug, data, { locales }),
		});
	};

	const reset: DummyWriter["reset"] = async (collections) => {
		for (const collection of collections) {
			// eslint-disable-next-line no-await-in-loop -- the reset order is the caller's reverse dependency order
			const deleted = await payload.delete({
				collection,
				where: { id: { exists: true } },
				depth: 0,
				overrideAccess: true,
				context: dummyContext(),
				/*
				 * Without this the operation skips trashed documents, and a fresh
				 * run would leave whatever an editor trashed behind. A no-op on
				 * every collection without `trash`.
				 */
				trash: true,
			});

			const ids = new Set(deleted.docs.map((it) => it.id));

			count(collection, "deleted", deleted.docs.length);

			for (const record of ledger.records()) {
				if (
					record.slug === collection &&
					record.id !== undefined &&
					ids.has(record.id)
				) {
					// eslint-disable-next-line no-await-in-loop -- one entry per document
					await ledger.forget(record);
				}
			}

			const [first] = deleted.errors;

			if (first) {
				reporter.warned?.({
					message:
						`documents in "${collection}" that stay because they could not be ` +
						`deleted: ${String(deleted.errors.length)}. The first reason: ` +
						first.message,
				});
			}
		}
	};

	/* Takes each undeclared record once, and answers what could not be deleted. */
	const sweep = async (
		records: readonly DummyRecord[],
	): Promise<{ record: DummyRecord; error: unknown }[]> => {
		const refused: { record: DummyRecord; error: unknown }[] = [];

		for (const record of records) {
			const { slug, key, id } = record;
			// eslint-disable-next-line no-await-in-loop -- deleting one document may take others with it
			const stored = await ledger.read(record);

			if (stored === undefined) {
				// eslint-disable-next-line no-await-in-loop -- as above
				await ledger.forget(record);

				continue;
			}

			/* Edited, trashed or untracked: it belongs to whoever left it so. */
			if (!ledger.owns(record) || stored.deletedAt || !stored.updatedAt) {
				continue;
			}

			if (!options.prune) {
				reporter.undeclared?.({ slug, key });

				continue;
			}

			if (!options.plan) {
				try {
					// eslint-disable-next-line no-await-in-loop -- as above
					await payload.delete({
						collection: slug,
						id: id as DummyDocumentId,
						depth: 0,
						overrideAccess: true,
						context: dummyContext(),
					});
				} catch (error) {
					refused.push({ record, error });

					continue;
				}
			}

			// eslint-disable-next-line no-await-in-loop -- as above
			await ledger.forget(record);
			count(slug, "deleted");
			report({
				kind: options.isUpload(slug) ? "upload" : "collection",
				slug,
				key,
				action: "deleted",
			});
		}

		return refused;
	};

	const undeclared: DummyWriter["undeclared"] = async () => {
		/*
		 * Newest first, because a document is created after what it requires. A
		 * global has no counterpart to delete, so it is never undeclared.
		 */
		let open = ledger
			.records()
			.filter((it) => it.id !== undefined && !store.located(it))
			.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));

		/* An older document may require a newer one, which the next pass deletes. */
		while (open.length > 0) {
			// eslint-disable-next-line no-await-in-loop -- a pass depends on what the one before deleted
			const refused = await sweep(open);
			const [first] = refused;

			if (first && refused.length === open.length) {
				decorate(subjectOf(first.record), first.error);
			}

			open = refused.map((it) => it.record);
		}
	};

	const unfinished: DummyWriter["unfinished"] = async () => {
		for (const record of ledger.records().filter((it) => it.pending)) {
			const subject = subjectOf(record);

			if (written.has(subject)) {
				/* A seed `only` left out may still declare the call. */
				if (!options.partial) {
					// eslint-disable-next-line no-await-in-loop -- one entry per document
					await ledger.save({ ...record, pending: undefined });
				}
			} else if (kept.has(subject)) {
				reporter.warned?.({
					message:
						`${subject} is missing refs or locales. A failed run left it ` +
						"unfinished, and this run kept it. Delete it, or run once with " +
						"force and without a keep option, to have the seed write it again.",
				});
			}
		}
	};

	return { doc, upload, global, reset, undeclared, unfinished };
};
