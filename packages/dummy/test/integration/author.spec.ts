import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { bootPayload, findAll, findOne } from "./helpers/payload.js";
import { isDummyWrite } from "../../src/context.js";
import { call, doc } from "../../src/entries.js";
import { localized } from "../../src/localized.js";
import { ref } from "../../src/ref.js";
import { runDummySeeds } from "../../src/run.js";
import { content } from "../builders/seeds.js";

import type { DummyReporter, DummyWriteEvent } from "../../src/reporter.js";
import type {
	DummyDocOptions,
	DummyRunOptions,
	DummySeed,
} from "../../src/types.js";
import type { CollectionConfig, Payload, PayloadRequest } from "payload";

interface Seen {
	operation: string;
	locale: unknown;
	user: unknown;
	dummy: boolean;
	agent: unknown;
}

const seen: Seen[] = [];

/** Records what a hook that sets the author would read. */
const messages: CollectionConfig = {
	slug: "messages",
	fields: [
		{ name: "key", type: "text", required: true, unique: true, index: true },
		{ name: "text", type: "text", localized: true },
		{ name: "answer", type: "relationship", relationTo: "messages" },
	],
	hooks: {
		beforeChange: [
			({ context, data, operation, req }) => {
				seen.push({
					operation,
					locale: req.locale,
					user: req.user && [req.user.collection, req.user.id],
					dummy: isDummyWrite(req),
					agent: context["agent"],
				});

				return data;
			},
		],
	},
};

/** Accounts outside the admin collection, which can be trashed. */
const members: CollectionConfig = {
	slug: "members",
	auth: true,
	trash: true,
	fields: [],
};

const invite = async (raw: Payload, req?: PayloadRequest) =>
	await raw.create({
		collection: "members",
		data: { email: "invited@example.com", password: "secret" },
		overrideAccess: true,
		...(req && { req }),
	});

/** Its hook creates a member. */
const teams: CollectionConfig = {
	slug: "teams",
	fields: [{ name: "name", type: "text", unique: true }],
	hooks: {
		afterChange: [
			async ({ req }) => {
				await invite(req.payload, req);
			},
		],
	},
};

const ada = ref("members", "ada@example.com");
const member = doc("members", { email: "ada@example.com", password: "secret" });

let payload: Payload;

beforeAll(async () => {
	({ payload } = await bootPayload({
		key: "author",
		collections: [messages, members, teams],
	}));
});

beforeEach(() => {
	seen.length = 0;
});

afterAll(async () => {
	await payload.destroy();
});

const run = async (
	seeds: readonly DummySeed[],
	options: Partial<DummyRunOptions> = {},
) => await runDummySeeds({ payload, seeds, ...options });

const memberId = async () =>
	(await findOne(payload, "members", { email: { equals: "ada@example.com" } }))
		.id;

const messagesOf = async (key: string) =>
	await findAll(payload, "messages", { key: { equals: key } });

describe("a document written as a user", () => {
	it("shows hooks the user and the context in every write", async () => {
		const seeds = (text: string) =>
			content(() => [
				member,
				doc(
					"messages",
					localized((t) => ({
						key: "all writes",
						text: t({ en: text, de: `${text} (de)` }),
						answer: ref("messages", "written later"),
					})),
					{ user: ada, context: { agent: "bot", dummy: false } },
				),
				doc("messages", { key: "written later" }),
			]);

		await run(seeds("First"));

		const as = {
			user: ["members", await memberId()],
			dummy: true,
			agent: "bot",
		};
		const without = { user: null, dummy: true, agent: undefined };

		/* The first write leaves the open ref out, so the replay writes the locales. */
		expect(seen).toEqual([
			{ operation: "create", locale: "en", ...as },
			{ operation: "create", locale: "en", ...without },
			{ operation: "update", locale: "en", ...as },
			{ operation: "update", locale: "de", ...as },
		]);

		seen.length = 0;
		await run(seeds("Second"));

		expect(seen).toEqual([
			{ operation: "update", locale: "en", ...as },
			{ operation: "update", locale: "de", ...as },
		]);
	});

	it("is not written again when only the user or the context changes", async () => {
		const loop: Record<string, unknown> = {
			tools: new Set(["search"]),
			call: () => undefined,
		};

		loop["self"] = loop;

		const seeds = (options?: DummyDocOptions) =>
			content(() => [member, doc("messages", { key: "same data" }, options)]);

		await run(seeds());

		const { writes } = await run(seeds({ user: ada, context: loop }));

		expect(writes.get("messages")).toMatchObject({ unchanged: 1 });
	});

	it("works with a user in the trash", async () => {
		await run(content(() => [member]));

		const id = await memberId();

		await payload.update({
			collection: "members",
			id,
			data: { deletedAt: new Date().toISOString() },
			overrideAccess: true,
		});
		await run(
			content(() => [doc("messages", { key: "trashed user" }, { user: ada })]),
		);

		expect(seen).toMatchObject([{ user: ["members", id] }]);

		await payload.update({
			collection: "members",
			id,
			data: { deletedAt: null },
			overrideAccess: true,
			trash: true,
		});
	});

	it("does not need the user of a document it leaves alone", async () => {
		const seeds = (options?: DummyDocOptions) =>
			content(() => [
				doc("messages", { key: "unchanged" }, options),
				doc("messages", { key: "kept" }, { ...options, keepIfExists: true }),
			]);

		await run(seeds());

		const { writes } = await run(
			seeds({ user: ref("members", "gone@example.com") }),
		);

		expect(writes.get("messages")).toMatchObject({ unchanged: 1, skipped: 1 });
	});
});

describe("a user that cannot write", () => {
	it.each([
		{
			which: "one from a collection without auth",
			user: ref("tags", "Ada"),
			message: /messages: the user tags:"Ada" is not in a collection with auth/,
		},
		{
			which: "a key of the wrong shape",
			user: ref("members", { email: "ada@example.com" }),
			message: /members: the natural key is the one field "email"/,
		},
	])("refuses $which before the first write", async ({ user, message }) => {
		await expect(
			run(
				content(() => [
					doc("messages", { key: "before" }),
					doc("messages", { key: "refused" }, { user }),
				]),
			),
		).rejects.toThrow(message);
		expect(await messagesOf("before")).toEqual([]);
	});

	it("names one that only a later entry writes", async () => {
		const seeds = content(() => [
			doc(
				"messages",
				{ key: "too early" },
				{ user: ref("members", "late@example.com") },
			),
			doc("members", { email: "late@example.com", password: "secret" }),
		]);
		const message =
			/its user members:"late@example.com" is not written yet\. Move the entry/;
		const warnings: string[] = [];

		await run(seeds, {
			plan: true,
			reporter: { warned: (event) => warnings.push(event.message) },
		});

		expect(warnings).toEqual([expect.stringMatching(message)]);
		await expect(run(seeds)).rejects.toThrow(message);
		expect(await messagesOf("too early")).toEqual([]);
	});
});

describe("a plan with a user", () => {
	it("accepts one that an earlier entry would create", async () => {
		const seeds = content(() => [
			doc("members", { email: "new@example.com", password: "secret" }),
			doc(
				"messages",
				{ key: "planned" },
				{ user: ref("members", "new@example.com") },
			),
		]);
		const planned: DummyWriteEvent[] = [];
		const wrote: DummyWriteEvent[] = [];
		const reporter: DummyReporter = {
			planned: (event) => planned.push(event),
			wrote: (event) => wrote.push(event),
		};
		const plan = await run(seeds, { plan: true, reporter });

		expect(seen).toEqual([]);
		expect(wrote).toEqual([]);

		const { writes } = await run(seeds, { reporter });

		expect(planned).toHaveLength(2);
		expect(wrote).toEqual(planned);
		expect(writes).toEqual(plan.writes);
	});

	it.each([
		{
			writer: "a call",
			entry: call("invite", async ({ payload: raw }) => {
				await invite(raw);
			}),
		},
		{ writer: "a hook", entry: doc("teams", { name: "Invites" }) },
	])(
		"warns once of one that $writer writes, and the run succeeds",
		async ({ entry }) => {
			await payload.delete({
				collection: "members",
				where: { email: { equals: "invited@example.com" } },
				overrideAccess: true,
			});

			const key = `invited by ${entry.type}`;
			const seeds = content(() => [
				entry,
				/* The forward ref queues the entry, so the replay meets the user again. */
				doc(
					"messages",
					{ key, answer: ref("messages", `${key}, later`) },
					{ user: ref("members", "invited@example.com") },
				),
				doc("messages", { key: `${key}, later` }),
			]);
			const warnings: string[] = [];
			const reporter: DummyReporter = {
				warned: ({ message }) => warnings.push(message),
			};

			await run(seeds, { plan: true, reporter });

			expect(warnings.filter((it) => it.includes("its user"))).toEqual([
				expect.stringMatching(
					/members:"invited@example.com" is not written yet/,
				),
			]);
			expect(await messagesOf(key)).toEqual([]);

			await run(seeds);

			expect(await messagesOf(key)).toHaveLength(1);
		},
	);
});
