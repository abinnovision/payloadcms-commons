import type { DummyWriteEvent } from "./reporter.js";
import type { DummyRecord, DummyStored } from "./types.js";

export interface DecisionState {
	/** The document or global the call addresses, as stored. */
	stored: DummyStored | undefined;
	/** Its record, undefined where no seed run wrote it. */
	record: DummyRecord | undefined;
	/** Whether nothing but a seed run has saved it since the seed wrote it. */
	owned: boolean;
	/** Whether one of the call's keep options leaves it alone. */
	kept: boolean;
	force: boolean;
	/** Whether it was created since the run started, as a hook of the run does. */
	createdInRun: boolean;
	/** Hash of the call's content, refs resolved. */
	input: string;
	/** Hash of the call's content, refs by name, as `pending` lists it. */
	call: string;
}

export type Decision =
	| { action: "create" | "unchanged" | "write" }
	| { action: "keep"; reason: NonNullable<DummyWriteEvent["reason"]> };

/**
 * Decides what one call does to its document or global. The first rule that
 * matches wins.
 *
 * A call listed in `pending` is unfinished: it is neither kept by its own keep
 * option nor unchanged, so the next run completes it.
 */
export const decide = (state: DecisionState): Decision => {
	const { stored, record } = state;
	const unfinished = record?.pending?.includes(state.call) ?? false;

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

	if (record.input === state.input && !unfinished) {
		return { action: "unchanged" };
	}

	return state.owned
		? { action: "write" }
		: { action: "keep", reason: "edited" };
};
