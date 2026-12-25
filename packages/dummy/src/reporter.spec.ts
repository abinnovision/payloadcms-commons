import { describe, expect, it, vi } from "vitest";

import { createDummyConsoleReporter } from "./reporter.js";

import type { DummyRunResult } from "./types.js";

/* The reporter's output is what an operator sees, so the lines are the outcome. */
const captured = (
	use: (reporter: ReturnType<typeof createDummyConsoleReporter>) => void,
	options?: { quiet?: boolean },
): string[] => {
	const lines: string[] = [];
	const spy = vi
		.spyOn(console, "log")
		.mockImplementation((line: unknown) => lines.push(String(line)));

	try {
		use(createDummyConsoleReporter(options));
	} finally {
		spy.mockRestore();
	}

	return lines;
};

const result = (over: Partial<DummyRunResult> = {}): DummyRunResult => ({
	durationMs: 1500,
	seeds: ["pages"],
	writes: new Map([
		["pages", { created: 2, updated: 1, unchanged: 0, skipped: 0, deleted: 0 }],
	]),
	replayed: 0,
	...over,
});

describe("createDummyConsoleReporter", () => {
	it("says whether the run is fresh or an upsert", () => {
		const lines = captured((it) =>
			it.runStarted?.({ seeds: ["a", "b"], fresh: true, plan: false }),
		);

		expect(lines.join("\n")).toMatch(/mode: fresh {2}seeds: 2/);
	});

	it("reports the per-collection tally and the duration", () => {
		const lines = captured((it) => it.runFinished?.(result()));

		expect(lines.join("\n")).toMatch(/pages\s+2 created,\s+1 updated/);
		expect(lines.join("\n")).toMatch(/done in 1\.5s/);
	});

	it("counts kept documents when a global was left alone", () => {
		const lines = captured((it) =>
			it.runFinished?.(
				result({
					writes: new Map([
						[
							"banner",
							{ created: 0, updated: 0, unchanged: 0, skipped: 1, deleted: 0 },
						],
					]),
				}),
			),
		);

		expect(lines.join("\n")).toMatch(/1 kept/);
	});

	it("counts unchanged documents", () => {
		const lines = captured((it) =>
			it.runFinished?.(
				result({
					writes: new Map([
						[
							"pages",
							{ created: 0, updated: 1, unchanged: 7, skipped: 0, deleted: 0 },
						],
					]),
				}),
			),
		);

		expect(lines.join("\n")).toMatch(/1 updated,\s+7 unchanged$/m);
	});

	/* What a run reports as left alone, in the lines after its summary starts. */
	const leftAlone = (
		reason: "edited" | "option" | "trashed" | "unowned",
		keys: string[],
		outdated: string[] = [],
	): string[] =>
		captured(
			(it) => {
				for (const key of keys) {
					it.wrote?.({
						kind: "collection",
						slug: "pages",
						key,
						action: "skipped",
						reason,
						...(outdated.includes(key) ? { outdated: true } : {}),
					});
				}

				it.runFinished?.(result());
			},
			{ quiet: true },
		).filter((line) => line.startsWith("dummy  kept"));

	it("names two edited documents and counts the rest, also when quiet", () => {
		expect(leftAlone("edited", ["/a", "/b", "/c", "/d"])).toEqual([
			'dummy  kept  pages "/a", pages "/b" and 2 more were saved since they ' +
				"were seeded. --force writes the seed's version.",
		]);
		expect(leftAlone("edited", ["/a"])).toEqual([
			'dummy  kept  pages "/a" was saved since it was seeded. --force writes ' +
				"the seed's version.",
		]);
	});

	it("says for how many edited documents the seed has newer data", () => {
		expect(leftAlone("edited", ["/a", "/b"], ["/b"])).toEqual([
			'dummy  kept  pages "/a" and pages "/b" were saved since they were ' +
				"seeded. The seed has newer data for 1 of them. --force writes the " +
				"seed's version.",
		]);
		expect(leftAlone("edited", ["/a"], ["/a"])).toEqual([
			'dummy  kept  pages "/a" was saved since it was seeded. The seed has ' +
				"newer data for it. --force writes the seed's version.",
		]);
	});

	it("counts documents the seed did not create, each once", () => {
		expect(leftAlone("unowned", ["/a", "/b", "/b"])).toEqual([
			"dummy  kept  2 documents exist but were not created by this seed. " +
				"--force takes them over.",
		]);
		expect(leftAlone("unowned", ["/a"])).toEqual([
			"dummy  kept  1 document exists but was not created by this seed. " +
				"--force takes it over.",
		]);
	});

	it("names documents in the trash", () => {
		expect(leftAlone("trashed", ["/a"])).toEqual([
			'dummy  kept  pages "/a" is in the trash.',
		]);
		expect(leftAlone("trashed", ["/a", "/b"])).toEqual([
			'dummy  kept  pages "/a" and pages "/b" are in the trash.',
		]);
	});

	it("leaves a keep option to the tally", () => {
		expect(leftAlone("option", ["/a"])).toEqual([]);
	});

	it("names undeclared documents and the flag that deletes them", () => {
		const lines = captured((it) => {
			it.undeclared?.({ slug: "tags", key: "old" });
			it.undeclared?.({ slug: "pages", key: "/2025" });
			it.undeclared?.({ slug: "pages", key: "/2024" });
			it.runFinished?.(result());
		});

		expect(lines).toContain(
			'dummy  undeclared  tags "old", pages "/2025" and 1 more. --prune ' +
				"deletes them.",
		);
	});

	it("prints a plan as one line per document it would change or keep", () => {
		const lines = captured(
			(it) => {
				const event = { kind: "collection", slug: "pages" } as const;

				it.runStarted?.({ seeds: ["pages"], fresh: false, plan: true });
				it.called?.({ name: "import" });
				it.planned?.({ ...event, key: "/new", action: "created" });
				it.planned?.({ ...event, key: "/changed", action: "updated" });
				it.planned?.({ ...event, key: "/same", action: "unchanged" });
				it.planned?.({
					...event,
					key: "/edited",
					action: "skipped",
					reason: "edited",
				});
				it.planned?.({
					...event,
					key: "/outdated",
					action: "skipped",
					reason: "edited",
					outdated: true,
				});
				it.planned?.({
					kind: "global",
					slug: "banner",
					key: "banner",
					action: "skipped",
					reason: "option",
				});
				it.planned?.({ ...event, key: "/old", action: "deleted" });
				it.undeclared?.({ slug: "tags", key: "old" });
				it.seedFinished?.({ id: "pages", durationMs: 1 });
				/* The replay of the created document. */
				it.planned?.({ ...event, key: "/new", action: "updated" });
				it.runFinished?.(result());
			},
			{ quiet: true },
		);

		expect(lines).toEqual([
			'dummy  call        "import" (not run, its writes are not shown)',
			'dummy  create      pages "/new"',
			'dummy  write       pages "/changed"',
			'dummy  keep        pages "/edited" (saved since it was seeded, --force ' +
				"writes the seed's version)",
			'dummy  keep        pages "/outdated" (newer data in the seed, saved ' +
				"since it was seeded, --force writes the seed's version)",
			'dummy  keep        global "banner" (keepIfExists applies)',
			'dummy  delete      pages "/old"',
			'dummy  undeclared  tags "old" (--prune deletes it)',
			"",
			expect.stringMatching(/^dummy {2}pages\s+2 created,\s+1 updated$/),
			"\ndummy  planned in 1.5s, nothing was written\n",
		]);
	});

	it("starts every run with nothing left alone", () => {
		const lines = captured((it) => {
			it.undeclared?.({ slug: "tags", key: "old" });
			it.runStarted?.({ seeds: [], fresh: false, plan: false });
			it.runFinished?.(result());
		});

		expect(lines.join("\n")).not.toContain("undeclared");
	});

	it("reports the replay only when something was deferred", () => {
		expect(captured((it) => it.runFinished?.(result())).join("\n")).not.toMatch(
			/replayed/,
		);
		expect(
			captured((it) => it.runFinished?.(result({ replayed: 2 }))).join("\n"),
		).toMatch(/replayed\s+2 documents/);
	});

	it("prints a warning even when quiet", () => {
		const lines = captured(
			(it) => it.warned?.({ message: "filenames are rewritten" }),
			{ quiet: true },
		);

		expect(lines.join("\n")).toContain("warning: filenames are rewritten");
	});

	it("drops the per-seed lines when quiet", () => {
		expect(
			captured((it) => it.seedFinished?.({ id: "pages", durationMs: 10 }), {
				quiet: true,
			}),
		).toEqual([]);
	});
});
