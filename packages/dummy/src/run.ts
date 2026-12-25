import { DummyNamedError, decorate, fail } from "./errors.js";
import { createIndexStore, describeUnresolved } from "./index-store.js";
import { openLedger } from "./ledger.js";
import { expandLocalized } from "./localized.js";
import { normalizeOptions } from "./options.js";
import { describeRef, ref } from "./ref.js";
import { collectRefs } from "./resolve.js";
import { createWriter } from "./writer.js";

import type { NormalizedOptions } from "./options.js";
import type {
	DummyCallContext,
	DummyEntry,
	DummyRef,
	DummyRunOptions,
	DummyRunResult,
	DummyWriteTally,
} from "./types.js";
import type { PendingWrite } from "./writer.js";

/*
 * Reads what every seed writes, by seed id. A natural key that cannot be told
 * is refused here, before it could stop the run halfway.
 */
const readEntries = async ({
	seeds,
	keyFor,
	identify,
	isAuth,
	localization,
}: NormalizedOptions): Promise<ReadonlyMap<string, readonly DummyEntry[]>> => {
	const declared = new Map<string, readonly DummyEntry[]>();

	for (const seed of seeds) {
		// eslint-disable-next-line no-await-in-loop -- in run order, so the first failure is always the same
		const entries = await seed.entries();

		for (const entry of entries) {
			if (entry.type === "call") {
				continue;
			}

			if (entry.type !== "global") {
				keyFor(entry.slug);
			}

			if (entry.type === "upload" && typeof entry.file !== "string") {
				const { name } = entry.file;

				if (name === "" || /[\\/]/.test(name)) {
					fail(
						`${entry.slug}: the file name "${name}" is empty or contains a ` +
							"path. Payload stores the last part only, so name the file by that.",
					);
				}
			}

			const { data, locales } = expandLocalized(
				entry.slug,
				entry.data,
				localization,
			);

			const user = entry.type === "doc" ? entry.options?.user : undefined;

			if (user && !isAuth(user.collection)) {
				fail(
					`${entry.slug}: the user ${describeRef(user)} is not in a collection ` +
						"with auth, so it cannot write a document.",
				);
			}

			for (const { collection, key } of collectRefs([data, locales, user])) {
				identify(collection, key);
			}
		}

		declared.set(seed.id, entries);
	}

	return declared;
};

/**
 * Runs every seed in the order given, then replays the entries whose refs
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
	const { payload, plan, reporter, seeds } = normalized;
	const tally = new Map<string, DummyWriteTally>();
	const pending: PendingWrite[] = [];
	const ledger = await openLedger(payload, plan);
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
	/* What a skipped call would write is not known, so an open ref is no error. */
	const skipsCalls =
		plan && [...declared.values()].flat().some((it) => it.type === "call");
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
		skipsCalls,
		startedAt,
		seedId: () => seedId,
		replaying: () => replaying,
	});

	const ctx: DummyCallContext = {
		payload,
		id: async (collection, key) => {
			const target = ref(collection, key);

			await store.warm([target]);

			const id = store.get(target);

			if (id === undefined) {
				throw new DummyNamedError(
					`id found no document ${describeUnresolved(target, store)}`,
				);
			}

			return id;
		},
	};

	const runEntry = async (entry: DummyEntry): Promise<void> => {
		switch (entry.type) {
			case "doc":
				await writer.doc(entry.slug, entry.data, entry.options);
				break;
			case "upload":
				await writer.upload(entry.slug, entry.file, entry.data);
				break;
			case "global":
				await writer.global(entry.slug, entry.data);
				break;
			case "call":
				reporter.called?.({ name: entry.name });

				if (!plan) {
					try {
						await entry.run(ctx);
					} catch (error) {
						decorate(`call "${entry.name}"`, error);
					}

					store.forget();
				}
		}
	};

	reporter.runStarted?.({
		seeds: seeds.map((seed) => seed.id),
		fresh: normalized.fresh,
		plan,
	});

	try {
		if (normalized.fresh && normalized.resetCollections.length > 0) {
			await writer.reset(normalized.resetCollections);
			reporter.reset?.({ collections: [...normalized.resetCollections] });
		}

		for (const seed of seeds) {
			const seedStartedAt = Date.now();

			seedId = seed.id;

			for (const entry of declared.get(seed.id) ?? []) {
				// eslint-disable-next-line no-await-in-loop -- entries are written in the order they are declared
				await runEntry(entry);
			}

			reporter.seedFinished?.({
				id: seed.id,
				durationMs: Date.now() - seedStartedAt,
			});
		}

		replaying = true;

		for (const entry of pending) {
			if (skipsCalls && entry.refs.some(isOpen)) {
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

			if (!skipsCalls) {
				fail(`${count} refs never resolved:\n${lines}`);
			}

			reporter.warned?.({
				message:
					`${count} refs stay open in this plan. A call may write their ` +
					`targets:\n${lines}`,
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
