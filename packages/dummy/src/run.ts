import { fail } from "./errors.js";
import { createIndexStore, describeUnresolved } from "./index-store.js";
import { openLedger } from "./ledger.js";
import { dummyLocalized, expandLocalized } from "./localized.js";
import { normalizeOptions } from "./options.js";
import { dummyPolyRef, dummyRef } from "./ref.js";
import { collectRefs } from "./resolve.js";
import { createWriter } from "./writer.js";

import type { NormalizedOptions } from "./options.js";
import type {
	DummyContext,
	DummyDocumentId,
	DummyEntriesContext,
	DummyEntry,
	DummyRef,
	DummyRunOptions,
	DummyRunResult,
	DummySeed,
	DummyWriteTally,
} from "./types.js";
import type { PendingWrite } from "./writer.js";

/* An entry is the recorded call, which the runner then makes on the context. */
const declare: DummyEntriesContext = {
	doc: (...args) => ({ write: "doc", args }),
	upload: (...args) => ({ write: "upload", args }),
	global: (...args) => ({ write: "global", args }),
	ref: dummyRef,
	polyRef: dummyPolyRef,
	localized: dummyLocalized,
};

/*
 * Reads what the seeds with `entries` write, by seed id. A natural key that
 * cannot be told is refused here, before it could stop the run halfway.
 */
const readEntries = async ({
	seeds,
	keyFor,
	identify,
	localization,
}: NormalizedOptions): Promise<ReadonlyMap<string, readonly DummyEntry[]>> => {
	const declared = new Map<string, readonly DummyEntry[]>();

	for (const seed of seeds) {
		// eslint-disable-next-line no-await-in-loop -- in run order, so the first failure is always the same
		const entries = (await seed.entries?.(declare)) ?? [];

		for (const { write, args } of entries) {
			const [slug] = args;

			if (write !== "global") {
				keyFor(slug);
			}

			const expanded = args.map((it) =>
				expandLocalized(slug, it, undefined, localization),
			);

			for (const { collection, key } of collectRefs(expanded)) {
				identify(collection, key);
			}
		}

		declared.set(seed.id, entries);
	}

	return declared;
};

/**
 * Runs every seed in dependency order, then replays the calls whose refs
 * pointed forward.
 *
 * A document is written only while nothing but a seed run has saved it. What
 * the seed owns is read before the first write and stored again at the end,
 * also after a failure.
 *
 * A plan takes the same path, up to the writes themselves.
 *
 * One replay pass is always enough: every queued document already exists, and a
 * prune never removes a natural key, so by the end of the seed loop every key a
 * ref could name is in the index.
 *
 * Throws on the first failure, so a partly written run is visible rather than
 * reported as success.
 *
 * @param options The instance, the seeds and the run's settings.
 */
export const runDummySeeds = async (
	options: DummyRunOptions,
): Promise<DummyRunResult> => {
	const startedAt = Date.now();
	const normalized = normalizeOptions(options);
	const { payload, reporter, seeds, unplanned } = normalized;
	const tally = new Map<string, DummyWriteTally>();
	const pending: PendingWrite[] = [];
	const ledger = await openLedger(payload, normalized.plan);
	const store = createIndexStore({
		payload,
		keyWhere: (collection, key) =>
			normalized.keyWhere(collection, normalized.keyFor(collection), key),
		identify: normalized.identify,
		renames: (collection) =>
			normalized.isUpload(collection) &&
			normalized.keyFor(collection) === "filename",
		recorded: ledger.get,
		records: ledger.records,
	});
	const declared = await readEntries(normalized);
	const isOpen = (ref: DummyRef): boolean => store.get(ref) === undefined;
	let seedId = "";
	let replaying = false;
	let replayed = 0;

	const writer = createWriter({
		options: normalized,
		store,
		ledger,
		tally,
		pending,
		startedAt,
		seedId: () => seedId,
		replaying: () => replaying,
	});

	const find = async (ref: DummyRef): Promise<DummyDocumentId | undefined> => {
		await store.warm([ref]);

		return store.get(ref);
	};

	const ctx: DummyContext = {
		doc: (collection, data, docOptions) =>
			writer.doc(collection, data, {
				locales: docOptions?.locales as Record<string, unknown> | undefined,
				keepIfExists: docOptions?.keepIfExists,
				keepIfSet: docOptions?.keepIfSet,
			}),
		upload: (collection, filePath, data) =>
			writer.upload(collection, filePath, data),
		global: (slug, data, globalOptions) =>
			writer.global(slug, data, {
				keepIfSet: globalOptions?.keepIfSet,
				locales: globalOptions?.locales as Record<string, unknown> | undefined,
			}),
		lookup: (collection, key) => find(dummyRef(collection, key)),
		id: async (collection, key) => {
			const ref = dummyRef(collection, key);

			return (
				(await find(ref)) ??
				fail(`ctx.id found no document ${describeUnresolved(ref, store)}`)
			);
		},
		ref: dummyRef,
		polyRef: dummyPolyRef,
		localized: dummyLocalized,
		payload,
	};

	const runSeed = async (seed: DummySeed): Promise<void> => {
		if (seed.run) {
			await seed.run(ctx);

			return;
		}

		for (const { write, args } of declared.get(seed.id) ?? []) {
			const call = ctx[write] as (...args: unknown[]) => Promise<unknown>;

			// eslint-disable-next-line no-await-in-loop -- entries are written in the order they are declared
			await call(...args);
		}
	};

	reporter.runStarted?.({
		seeds: seeds.map((seed) => seed.id),
		fresh: normalized.fresh,
		plan: normalized.plan,
	});

	if (unplanned.length > 0) {
		reporter.warned?.({
			message:
				`not planned, because they have run instead of entries: ` +
				`${unplanned.join(", ")}. Undeclared documents are not reported ` +
				"either, because these seeds may declare them.",
		});
	}

	try {
		if (normalized.fresh && normalized.resetCollections.length > 0) {
			await writer.reset(normalized.resetCollections);
			reporter.reset?.({ collections: [...normalized.resetCollections] });
		}

		for (const seed of seeds) {
			const seedStartedAt = Date.now();

			seedId = seed.id;
			// eslint-disable-next-line no-await-in-loop -- seeds run in dependency order, so one at a time
			await runSeed(seed);
			reporter.seedFinished?.({
				id: seed.id,
				durationMs: Date.now() - seedStartedAt,
			});
		}

		replaying = true;

		for (const entry of pending) {
			/* A seed the plan left out may write the target before this call. */
			if (unplanned.length > 0 && entry.refs.some(isOpen)) {
				continue;
			}

			seedId = entry.seedId;
			// eslint-disable-next-line no-await-in-loop -- the replay writes in the order the seeds queued
			await entry.replay();
			replayed += 1;
		}

		/*
		 * Checked after the replay rather than during it: a ref unresolved now is
		 * genuinely unsatisfiable, and the message is worth more than an early
		 * exit.
		 */
		const stranded = pending.flatMap((entry) =>
			entry.refs.filter(isOpen).map((ref) => ({ entry, ref })),
		);

		if (stranded.length > 0) {
			const lines = stranded
				.map(
					({ entry, ref }) =>
						`  ${entry.subject} (seed "${entry.seedId}") -> ` +
						describeUnresolved(ref, store),
				)
				.join("\n");
			const count = String(stranded.length);

			if (unplanned.length === 0) {
				fail(`${count} refs never resolved:\n${lines}`);
			}

			reporter.warned?.({
				message:
					`${count} refs stay open in this plan. A seed that is not planned ` +
					`may write their targets:\n${lines}`,
			});
		}

		if (!normalized.partial) {
			await writer.undeclared();
		}

		await writer.unfinished();
	} catch (error) {
		/* What failed is worth more than a ledger that could not be updated. */
		await ledger.settle().catch(() => undefined);

		throw error;
	}

	await ledger.settle();

	const result: DummyRunResult = {
		durationMs: Date.now() - startedAt,
		seeds: seeds.map((seed) => seed.id),
		writes: tally,
		replayed,
	};

	reporter.runFinished?.(result);

	return result;
};
