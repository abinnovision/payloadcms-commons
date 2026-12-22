import process from "node:process";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { bootPayload } from "./helpers/payload.js";
import { runDummyCli } from "../../src/cli/index.js";
import { defineDummySeed } from "../../src/define-seed.js";
import { entries } from "../builders/seeds.js";

import type { DummySeed } from "../../src/types.js";
import type { Payload } from "payload";

let payload: Payload;

beforeAll(async () => {
	({ payload } = await bootPayload({ key: "cli" }));
});

afterEach(() => {
	process.exitCode = undefined;
});

afterAll(async () => {
	await payload.destroy();
});

/*
 * The CLI destroys the instance it is given, which would end the shared one, so
 * it is handed a thunk whose destroy is a no-op. Everything else is real.
 */
const borrowed = (): Promise<Payload> =>
	Promise.resolve(
		new Proxy(payload, {
			get: (target, key) =>
				key === "destroy" ? () => Promise.resolve() : target[key as never],
		}),
	);

const run = async (
	argv: string[],
	seeds: readonly DummySeed[] = [
		defineDummySeed({
			id: "pages",
			run: async (ctx) => {
				await ctx.doc("pages", { slug: "/cli", title: "CLI" });
			},
		}),
	],
): Promise<{ code: number; out: string }> => {
	const lines: string[] = [];
	const spy = vi
		.spyOn(console, "log")
		.mockImplementation((line: unknown) => lines.push(String(line)));

	try {
		const code = await runDummyCli({ payload: borrowed, seeds, argv });

		return { code, out: lines.join("\n") };
	} finally {
		spy.mockRestore();
	}
};

describe("runDummyCli", () => {
	it("answers 0 and seeds on a clean run", async () => {
		const { code, out } = await run([]);

		expect(code).toBe(0);
		expect(out).toMatch(/done in/);
	});

	it("prints the tally", async () => {
		const { out } = await run([]);

		expect(out).toMatch(/pages\s+\d+ created|pages\s+\d+ updated/);
	});

	it("drops the per-seed lines when quiet, keeping the tally", async () => {
		const { out } = await run(["--quiet"]);

		expect(out).not.toMatch(/mode: upsert/);
		expect(out).toMatch(/done in/);
	});

	it("reaches the reset path when fresh is passed", async () => {
		const seeds = [
			defineDummySeed({
				id: "tags",
				run: async (ctx) => {
					await ctx.doc("tags", { name: "Kept by the seed" });
				},
			}),
		];

		await run([], seeds);
		await payload.create({
			collection: "tags",
			data: { name: "Written by hand" },
			overrideAccess: true,
		});

		const { code } = await runDummyCli({
			payload: borrowed,
			seeds,
			argv: ["--fresh"],
			resetCollections: ["tags"],
			reporter: {},
		}).then((c) => ({ code: c }));
		const found = await payload.find({
			collection: "tags",
			limit: 0,
			pagination: false,
			overrideAccess: true,
		});

		expect(code).toBe(0);
		// The hand-written row is gone; only what the seed declares is left.
		expect(found.docs.map((doc) => doc["name"])).toEqual(["Kept by the seed"]);
	});

	it("runs only the named seed", async () => {
		const seeds = [
			defineDummySeed({
				id: "pages",
				run: async (ctx) => {
					await ctx.doc("pages", { slug: "/only-pages", title: "Pages" });
				},
			}),
			defineDummySeed({
				id: "tags",
				run: async (ctx) => {
					await ctx.doc("tags", { name: "Skipped" });
				},
			}),
		];

		await run(["--only", "pages"], seeds);

		const tags = await payload.find({
			collection: "tags",
			where: { name: { equals: "Skipped" } },
			overrideAccess: true,
		});

		expect(tags.docs).toHaveLength(0);
	});

	const tagSeeds = (...names: string[]) => [
		defineDummySeed({
			id: "tags",
			run: async (ctx) => {
				for (const name of names) {
					// eslint-disable-next-line no-await-in-loop -- one write at a time
					await ctx.doc("tags", { name });
				}
			},
		}),
	];

	it("says what it kept, and writes it when force is passed", async () => {
		const seeds = [
			defineDummySeed({
				id: "snippets",
				run: async (ctx) => {
					await ctx.doc("snippets", { key: "forced", body: "Seeded" });
				},
			}),
		];

		await payload.create({
			collection: "snippets",
			data: { key: "forced", body: "By a person" },
			overrideAccess: true,
		});

		const plain = await run([], seeds);

		expect(plain.code).toBe(0);
		expect(plain.out).toMatch(
			/kept {2}1 document exists but was not created by this seed/,
		);

		await run(["--force"], seeds);

		const found = await payload.find({
			collection: "snippets",
			where: { key: { equals: "forced" } },
			overrideAccess: true,
		});

		expect(found.docs[0]?.["body"]).toBe("Seeded");
	});

	it("names an undeclared document, and deletes it when prune is passed", async () => {
		await run([], tagSeeds("Declared", "Dropped"));

		const plain = await run([], tagSeeds("Declared"));

		expect(plain.out).toMatch(/undeclared {2}.*tags "Dropped"/);

		const { out } = await run(["--prune"], tagSeeds("Declared"));
		const found = await payload.find({
			collection: "tags",
			where: { name: { in: ["Declared", "Dropped"] } },
			overrideAccess: true,
		});

		/* The tags of the other tests are undeclared here, too. */
		expect(out).toMatch(/tags\s+.*\d+ deleted/);
		expect(found.docs.map((doc) => doc["name"])).toEqual(["Declared"]);
	});

	it("shows what a run would do with --plan, answers 0 and writes nothing", async () => {
		const seeds = entries((d) => [
			d.doc("tags", { name: "Shown" }),
			d.doc("books", {
				title: "Shown",
				author: d.ref("authors", "Shown later"),
			}),
			d.doc("authors", { name: "Shown later" }),
		]);
		const { code, out } = await run(["--plan"], seeds);

		expect(code).toBe(0);
		expect(out).toMatch(/mode: plan/);
		expect(out.split("\n").filter((it) => / create | write /.test(it))).toEqual(
			[
				'dummy  create      tags "Shown"',
				'dummy  create      books "Shown"',
				'dummy  create      authors "Shown later"',
			],
		);
		expect(out).toMatch(/planned in .*, nothing was written/);
		expect(
			await payload.count({
				collection: "authors",
				where: { name: { equals: "Shown later" } },
				overrideAccess: true,
			}),
		).toEqual({ totalDocs: 0 });
	});

	it("shows what prune and force would do when --plan is added", async () => {
		await run([], tagSeeds("Plan declared", "Plan dropped"));
		await payload.create({
			collection: "tags",
			data: { name: "Plan theirs" },
			overrideAccess: true,
		});

		const { out } = await run(
			["--plan", "--prune", "--force"],
			entries((d) => [
				d.doc("tags", { name: "Plan declared" }),
				d.doc("tags", { name: "Plan theirs" }),
			]),
		);

		expect(out).toMatch(/ write {7}tags "Plan theirs"/);
		expect(out).toMatch(/ delete {6}tags "Plan dropped"/);
		expect(
			await payload.count({
				collection: "tags",
				where: { name: { equals: "Plan dropped" } },
				overrideAccess: true,
			}),
		).toEqual({ totalDocs: 1 });
	});

	it("answers 1 when a planned ref can never resolve", async () => {
		const { code, out } = await run(
			["--plan"],
			entries((d) => [
				d.doc("books", { title: "Lost", author: d.ref("authors", "Nobody") }),
			]),
		);

		expect(code).toBe(1);
		expect(out).toMatch(/failed: 1 refs never resolved:.*authors:"Nobody"/s);
	});

	it("lists the seeds on --help, without touching the database", async () => {
		const { code, out } = await run(["--help"]);

		expect(code).toBe(0);
		for (const flag of [
			"--force",
			"--fresh",
			"--prune",
			"--plan",
			"--only",
			"--quiet",
		]) {
			expect(out).toContain(`  ${flag}`);
		}

		expect(out).toMatch(/Seeds: pages/);
	});

	it("answers 1 and sets the exit code when a seed fails", async () => {
		const { code, out } = await run(
			[],
			[
				defineDummySeed({
					id: "boom",
					run: () => Promise.reject(new Error("seed exploded")),
				}),
			],
		);

		expect(code).toBe(1);
		expect(process.exitCode).toBe(1);
		expect(out).toMatch(/failed: seed exploded/);
	});

	it("prints the cause chain, so a Payload error is visible", async () => {
		const { out } = await run(
			[],
			[
				defineDummySeed({
					id: "pages",
					run: async (ctx) => {
						await ctx.doc("pages", { slug: "/no-title" });
					},
				}),
			],
		);

		expect(out).toMatch(/caused by:/);
	});

	it("asks about the database for a refused connection, not for a missing file", async () => {
		const failing = (fail: DummySeed["run"]): DummySeed[] => [
			defineDummySeed({ id: "failing", run: fail! }),
		];
		const refused = await run(
			[],
			failing(() => Promise.reject(new Error("connect ECONNREFUSED"))),
		);
		const missing = await run(
			[],
			failing(async (ctx) => {
				await ctx.upload("media", "/nowhere/missing.png");
			}),
		);

		expect(refused.out).toContain("is the database reachable?");
		expect(missing.out).toMatch(/failed: media "missing\.png": ENOENT/);
		expect(missing.out).not.toContain("is the database reachable?");
	});

	it("answers 1 when Payload does not start", async () => {
		const lines: string[] = [];
		const spy = vi
			.spyOn(console, "log")
			.mockImplementation((line: unknown) => lines.push(String(line)));
		const code = await runDummyCli({
			payload: () => Promise.reject(new Error("no secret")),
			seeds: [],
			argv: [],
		}).finally(() => {
			spy.mockRestore();
		});

		expect(code).toBe(1);
		expect(lines.join("\n")).toContain("failed: no secret");
	});

	it("prefixes a failure once, not twice", async () => {
		const { out } = await run(["--only", "nope"]);

		expect(out).toContain('[payloadcms-dummy] failed: No seed named "nope"');
		expect(out).not.toContain("failed: [payloadcms-dummy]");
	});

	it("answers 1 on an unknown flag rather than throwing", async () => {
		const { code, out } = await run(["--nope"]);

		expect(code).toBe(1);
		expect(out).toMatch(/--fresh/);
	});
});
