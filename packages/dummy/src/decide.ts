import type { DummyWriteEvent } from "./reporter.js";
import type { DummyRecord, DummyStored } from "./types.js";

export interface DecisionState {
	/** The document or global the entry addresses, as stored. */
	stored: DummyStored | undefined;
	/** Its record, undefined where no seed run wrote it. */
	record: DummyRecord | undefined;
	/** Whether nothing but a seed run has saved it since the seed wrote it. */
	owned: boolean;
	/** Whether `keepIfExists` leaves it alone. */
	kept?: boolean | undefined;
	force: boolean;
	/** Whether it was created since the run started, as a hook of the run does. */
	createdInRun: boolean;
	/** Hash of the entry's content, refs resolved. */
	input: string;
	/** Hash of the entry's content, refs by name, as `pending` lists it. */
	name: string;
}

export type Decision =
	| { action: "create" | "unchanged" | "write" }
	| {
			action: "keep";
			reason: NonNullable<DummyWriteEvent["reason"]>;
			outdated?: true;
	  };

/**
 * Decides what one entry does to its document or global. The first rule that
 * matches wins.
 *
 * An entry listed in `pending` is unfinished: it is neither kept by its own
 * `keepIfExists` nor in line with the seed, so the next run completes it.
 */
export const decide = (state: DecisionState): Decision => {
	const { stored, record } = state;
	const unfinished = record?.pending?.includes(state.name) ?? false;

	if (stored === undefined) {
		return { action: "create" };
	}

	if (stored.deletedAt) {
		return { action: "keep", reason: "trashed" };
	}

	if (state.kept && !unfinished) {
		return { action: "keep", reason: "option" };
	}

	if (state.force) {
		return { action: "write" };
	}

	if (record === undefined) {
		return state.createdInRun
			? { action: "write" }
			: { action: "keep", reason: "unowned" };
	}

	const outdated = record.input !== state.input || unfinished;

	if (!state.owned) {
		return {
			action: "keep",
			reason: "edited",
			...(outdated ? { outdated } : {}),
		};
	}

	return { action: outdated ? "write" : "unchanged" };
};
