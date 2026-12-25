import type { DummyRunResult, DummyWriteTally } from "./types.js";

export interface DummyWriteEvent {
	kind: "collection" | "global" | "upload";
	slug: string;
	/** The natural key, or the global's slug. */
	key: string;
	/** `"deferred"` means the write landed without its forward refs. */
	action:
		"created" | "deferred" | "deleted" | "skipped" | "unchanged" | "updated";
	/**
	 * Why a document was skipped: its `keepIfExists`, or because it is in
	 * the trash, was not created by a seed, or was saved since the seed wrote it.
	 */
	reason?: "edited" | "option" | "trashed" | "unowned";
	/** For `"edited"`: the seed would write something it has not written yet. */
	outdated?: true;
}

/**
 * Everything a run makes visible.
 *
 * Every member is optional and none is supplied by default, so the library
 * writes nothing and a consumer can route a run into their own logger.
 */
export interface DummyReporter {
	runStarted?: (event: {
		seeds: readonly string[];
		fresh: boolean;
		plan: boolean;
	}) => void;
	reset?: (event: { collections: readonly string[] }) => void;
	seedFinished?: (event: { id: string; durationMs: number }) => void;
	wrote?: (event: DummyWriteEvent) => void;
	/**
	 * What a plan found a run would do, in place of {@link wrote}. It says
	 * `"created"` or `"updated"` where the run says `"deferred"`.
	 */
	planned?: (event: DummyWriteEvent) => void;
	/** A `call` entry is next. A plan reports it in place of running it. */
	called?: (event: { name: string }) => void;
	/** An earlier run wrote this document, and no seed declares it any more. */
	undeclared?: (event: { slug: string; key: string }) => void;
	warned?: (event: { message: string }) => void;
	runFinished?: (event: DummyRunResult) => void;
}

const pad = (value: number): string => String(value).padStart(3);

const summarise = (tally: DummyWriteTally): string =>
	`${pad(tally.created)} created, ${pad(tally.updated)} updated` +
	(tally.unchanged > 0 ? `, ${pad(tally.unchanged)} unchanged` : "") +
	(tally.skipped > 0 ? `, ${pad(tally.skipped)} kept` : "") +
	(tally.deleted > 0 ? `, ${pad(tally.deleted)} deleted` : "");

const nameOf = ({
	kind,
	slug,
	key,
}: Pick<DummyWriteEvent, "key" | "kind" | "slug">): string =>
	`${kind === "global" ? kind : slug} "${key}"`;

/** How a plan names what a run would do. An unchanged document is counted only. */
const VERBS: Partial<Record<DummyWriteEvent["action"], string>> = {
	created: "create",
	updated: "write",
	skipped: "keep",
	deleted: "delete",
};

const REASONS: Record<NonNullable<DummyWriteEvent["reason"]>, string> = {
	edited: "saved since it was seeded, --force writes the seed's version",
	option: "keepIfExists applies",
	trashed: "in the trash",
	unowned: "not created by this seed, --force takes it over",
};

/** Two names are enough to recognise the documents without listing them all. */
const listNames = (names: ReadonlySet<string>): string => {
	const listed = [...names].slice(0, 2);
	const rest = names.size - listed.length;

	return rest > 0
		? `${listed.join(", ")} and ${String(rest)} more`
		: listed.join(" and ");
};

/**
 * The reporter the CLI installs: a line per seed, then what the run left alone,
 * the per-collection tally and the duration.
 *
 * Per-document events are aggregated rather than printed, because a seed writes
 * dozens and the tally is what an operator reads. A plan prints a line for each
 * document it would change or keep, because those lines are what it is for.
 *
 * @param options `quiet` keeps the tally, the warnings, what was left alone and
 * the lines of a plan, dropping the rest.
 */
export const createDummyConsoleReporter = (
	options: { quiet?: boolean | undefined } = {},
): DummyReporter => {
	const quiet = options.quiet ?? false;
	const write = (line: string): void => {
		// eslint-disable-next-line no-console -- A seed CLI's interface is stdout.
		console.log(line);
	};

	/* Sets, because two entries may name the same document. */
	const edited = new Set<string>();
	const outdated = new Set<string>();
	const unowned = new Set<string>();
	const trashed = new Set<string>();
	const undeclared = new Set<string>();
	const lists = { edited, unowned, trashed };
	const planned = new Set<string>();
	let plan = false;

	const writePlanned = (verb: string, name: string, note = ""): void => {
		/* Without the verb, so a document the replay updates is only a create. */
		const outcome = `${name} ${note}`;

		if (!planned.has(outcome)) {
			planned.add(outcome);
			write(`dummy  ${verb.padEnd(11)} ${name}${note && ` (${note})`}`);
		}
	};

	const writeLeftAlone = (): void => {
		const [has, it] =
			edited.size === 1 ? ["was", "it was"] : ["were", "they were"];

		if (edited.size > 0) {
			write(
				`dummy  kept  ${listNames(edited)} ${has} saved since ${it} seeded.` +
					(outdated.size > 0
						? ` The seed has newer data for ` +
							`${edited.size === 1 ? "it" : `${String(outdated.size)} of them`}.`
						: "") +
					" --force writes the seed's version.",
			);
		}

		if (unowned.size > 0) {
			write(
				unowned.size === 1
					? "dummy  kept  1 document exists but was not created by this seed. " +
							"--force takes it over."
					: `dummy  kept  ${String(unowned.size)} documents exist but were not ` +
							"created by this seed. --force takes them over.",
			);
		}

		if (trashed.size > 0) {
			write(
				`dummy  kept  ${listNames(trashed)} ` +
					`${trashed.size === 1 ? "is" : "are"} in the trash.`,
			);
		}

		if (undeclared.size > 0) {
			write(
				`dummy  undeclared  ${listNames(undeclared)}. --prune deletes ` +
					`${undeclared.size === 1 ? "it" : "them"}.`,
			);
		}
	};

	return {
		runStarted: (event) => {
			for (const names of [
				edited,
				outdated,
				unowned,
				trashed,
				undeclared,
				planned,
			]) {
				names.clear();
			}

			({ plan } = event);

			if (!quiet) {
				const mode = event.fresh ? "fresh" : "upsert";

				write(
					`\ndummy  mode: ${plan ? "plan" : mode}  ` +
						`seeds: ${String(event.seeds.length)}\n`,
				);
			}
		},
		reset: ({ collections }) => {
			if (!quiet) {
				write(`dummy  cleared ${collections.join(", ")}`);
			}
		},
		seedFinished: ({ id, durationMs }) => {
			if (!quiet && !plan) {
				write(`dummy  ${id.padEnd(16)} ${(durationMs / 1000).toFixed(2)}s`);
			}
		},
		wrote: (event) => {
			if (event.reason !== undefined && event.reason !== "option") {
				lists[event.reason].add(nameOf(event));
			}

			if (event.outdated) {
				outdated.add(nameOf(event));
			}
		},
		planned: (event) => {
			const verb = VERBS[event.action];

			if (verb) {
				const reason = event.reason ? REASONS[event.reason] : "";

				writePlanned(
					verb,
					nameOf(event),
					event.outdated ? `newer data in the seed, ${reason}` : reason,
				);
			}
		},
		called: ({ name }) => {
			if (plan) {
				writePlanned("call", `"${name}"`, "not run, its writes are not shown");
			}
		},
		undeclared: ({ slug, key }) => {
			const name = `${slug} "${key}"`;

			if (plan) {
				writePlanned("undeclared", name, "--prune deletes it");
			} else {
				undeclared.add(name);
			}
		},
		warned: ({ message }) => {
			write(`dummy  warning: ${message}`);
		},
		runFinished: ({ writes, durationMs, replayed }) => {
			write("");
			writeLeftAlone();

			for (const [slug, tally] of writes) {
				write(`dummy  ${slug.padEnd(16)} ${summarise(tally)}`);
			}

			if (replayed > 0) {
				write(
					`dummy  ${"replayed".padEnd(16)} ${pad(replayed)} documents ` +
						"completed after their refs were written",
				);
			}

			const took = `${(durationMs / 1000).toFixed(1)}s`;

			write(
				plan
					? `\ndummy  planned in ${took}, nothing was written\n`
					: `\ndummy  done in ${took}\n`,
			);
		},
	};
};
