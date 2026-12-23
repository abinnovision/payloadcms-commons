import { describe, expect, it } from "vitest";

import { decide } from "./decide.js";

import type { DecisionState } from "./decide.js";

const record = { slug: "pages", key: "/", id: 1, input: "same" };

/** An owned document the seed has changed for, so it would be written. */
const decided = (over: Partial<DecisionState>): ReturnType<typeof decide> =>
	decide({
		stored: { id: 1 },
		record,
		owned: true,
		kept: false,
		force: false,
		createdInRun: false,
		input: "changed",
		call: "call",
		...over,
	});

const trashed = { id: 1, deletedAt: "2026-01-01T00:00:00.000Z" };
const unfinished = { ...record, pending: ["other", "call"] };

describe("decide", () => {
	it("creates what does not exist", () => {
		expect(decided({ stored: undefined, record: undefined })).toEqual({
			action: "create",
		});
	});

	it("keeps a document in the trash, even with force", () => {
		expect(decided({ stored: trashed, force: true, kept: true })).toEqual({
			action: "keep",
			reason: "trashed",
		});
	});

	it("keeps a document its call wants kept, even with force", () => {
		expect(decided({ kept: true, force: true })).toEqual({
			action: "keep",
			reason: "option",
		});
	});

	it("completes a kept call that is unfinished, but not another one's", () => {
		expect(decided({ kept: true, record: unfinished })).toEqual({
			action: "write",
		});
		expect(
			decided({ kept: true, record: { ...record, pending: ["other"] } }),
		).toEqual({ action: "keep", reason: "option" });
	});

	it("writes anything else with force", () => {
		expect(decided({ force: true, record: undefined })).toEqual({
			action: "write",
		});
		expect(decided({ force: true, input: "same" })).toEqual({
			action: "write",
		});
		expect(decided({ force: true, owned: false })).toEqual({
			action: "write",
		});
	});

	it("keeps a document without a record", () => {
		expect(decided({ record: undefined, owned: false })).toEqual({
			action: "keep",
			reason: "unowned",
		});
	});

	it("writes a document without a record that this run created", () => {
		expect(
			decided({ record: undefined, owned: false, createdInRun: true }),
		).toEqual({ action: "write" });
	});

	it("leaves an owned document that is in line with the seed", () => {
		expect(decided({ input: "same" })).toEqual({ action: "unchanged" });
	});

	it("keeps an edited document the seed has not changed for", () => {
		expect(decided({ input: "same", owned: false })).toEqual({
			action: "keep",
			reason: "edited",
		});
	});

	it("does not take an unfinished call for being in line", () => {
		expect(decided({ input: "same", record: unfinished })).toEqual({
			action: "write",
		});
	});

	it("keeps an edited document the seed has changed for", () => {
		expect(decided({ owned: false })).toEqual({
			action: "keep",
			reason: "edited",
			outdated: true,
		});
	});

	it("does not complete an unfinished call over an edit", () => {
		expect(
			decided({
				owned: false,
				kept: true,
				input: "same",
				record: unfinished,
			}),
		).toEqual({ action: "keep", reason: "edited", outdated: true });
	});

	it("writes an owned document the seed has changed for", () => {
		expect(decided({})).toEqual({ action: "write" });
	});
});
