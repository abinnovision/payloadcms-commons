import { payloadMajor } from "@internal/test-utils/payload-major";
import { sqliteAdapter } from "@payloadcms/db-sqlite";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";
import { applyChangeSet, proposeChangeSet } from "../../src/changes/index.js";
import { createMcpxClient } from "../../src/local.js";
import { ledgers } from "../fixtures/security.js";

import type { Booted } from "./helpers/payload.js";
import type {
	McpxChangeSet,
	McpxChangeSetInput,
	McpxOnPropose,
} from "../../src/changes/index.js";
import type { McpxRequestContext, McpxUser } from "../../src/types.js";
import type { Access, CollectionConfig, PayloadRequest } from "payload";

const DB_FILE = join(
	tmpdir(),
	`mcpx-changes-access-${String(process.pid)}-v${String(payloadMajor())}.db`,
);

const removeDbFiles = async (): Promise<void> => {
	for (const suffix of ["", "-wal", "-shm", "-journal"]) {
		await rm(`${DB_FILE}${suffix}`, { force: true });
	}
};

const mcpxOf = (req: PayloadRequest): McpxRequestContext | undefined =>
	req.context["mcpx"];

// The update rule of `gated`, swapped per test.
let gate: Access = () => true;

const gated: CollectionConfig = {
	slug: "gated",
	access: { update: (args) => gate(args) },
	fields: [{ name: "title", type: "text" }],
};

/*
 * A host hook that swallows a failed Payload read. Payload 3 rolls back the
 * shared transaction on that error, so the write that follows reports success.
 * Payload 4 only rolls back from the operation that owns the transaction.
 */
const hooked: CollectionConfig = {
	slug: "hooked",
	hooks: {
		afterChange: [
			async ({ req }) => {
				// Only on apply, so seeding the document is not rolled back too.
				if (mcpxOf(req)?.change?.phase !== "apply") {
					return;
				}

				await req.payload
					.findByID({ collection: "hooked" as never, id: 999_999, req })
					.catch(() => undefined);
			},
		],
	},
	fields: [{ name: "title", type: "text" }],
};

// What applying a set through `hooked` ends with, per Payload major.
const ROLLBACK =
	payloadMajor() === 3
		? {
				result: {
					status: "failed",
					problems: [{ index: 1, reason: "transactionLost" }],
				},
				tagsAdded: 0,
				title: "Hooked",
			}
		: { result: { status: "applied" }, tagsAdded: 1, title: "Hooked!" };

// What every read of `probes` saw on the request.
const seen: { phase: string | undefined; write: boolean }[] = [];

const probes: CollectionConfig = {
	slug: "probes",
	access: {
		read: ({ req }) => {
			const mcpx = mcpxOf(req);

			if (mcpx) {
				seen.push({
					phase: mcpx.change?.phase,
					write: mcpx.scopes.has("write"),
				});
			}

			return true;
		},
	},
	fields: [{ name: "title", type: "text" }],
};

const sets: McpxChangeSet[] = [];

const sink: McpxOnPropose = (changeSet) => {
	sets.push(changeSet);

	return Promise.resolve({ id: `set-${String(sets.length)}` });
};

const retitle = (
	collection: string,
	id: number | string,
	title: string,
): McpxChangeSetInput => ({
	agent: { title: "Retitle" },
	operations: [
		{
			tool: "patchDocument",
			summary: "Retitle.",
			args: {
				collection,
				id,
				locale: "en",
				patches: [{ op: "replace", path: "/title", value: title }],
			},
		},
	],
});

describe("change sets and access", () => {
	let booted: Booted;
	let agent: McpxUser;
	let reviewer: McpxUser;

	const create = async (
		collection: string,
		data: Record<string, unknown>,
	): Promise<{ id: number | string }> =>
		await booted.payload.create({
			collection: collection as never,
			data: data,
			overrideAccess: true,
		});

	const userOf = async (email: string): Promise<McpxUser> => ({
		...(await booted.payload.create({
			collection: "users",
			data: { email, password: "mcpx-secret" },
			overrideAccess: true,
		})),
		collection: "users",
	});

	const propose = async (input: McpxChangeSetInput) =>
		await proposeChangeSet(booted.payload, {
			user: agent,
			scopes: ["read", "propose"],
			input,
		});

	beforeAll(async () => {
		await removeDbFiles();

		booted = await bootPayload({
			key: "mcpx-integration-changes-access",
			db: sqliteAdapter({
				client: { url: `file:${DB_FILE}` },
				transactionOptions: {},
			}),
			collections: [ledgers, gated, hooked, probes],
			plugin: {
				changes: { onPropose: sink },
				collections: {
					hooked: true,
					ledgers: { access: { publish: false } },
					gated: true,
					probes: true,
					tags: true,
				},
			},
		});

		agent = await userOf("agent@example.com");
		reviewer = await userOf("editor@example.com");
	});

	afterAll(async () => {
		await booted.payload.destroy();
		await removeDbFiles();
	});

	it("refuses a proposal the proposer's row-level access denies", async () => {
		const open = await create("ledgers", { title: "Open" });
		const frozen = await create("ledgers", { title: "Frozen", frozen: true });

		expect(await propose(retitle("ledgers", open.id, "Open!"))).toMatchObject({
			status: "valid",
		});
		expect(
			await propose(retitle("ledgers", frozen.id, "Frozen!")),
		).toMatchObject({
			status: "refused",
			problems: [{ index: 0, reason: "forbidden" }],
		});
	});

	it("fails the set when the database rolls it back during an op", async () => {
		const tags = async (): Promise<number> =>
			(await booted.payload.count({ collection: "tags", overrideAccess: true }))
				.totalDocs;
		const doc = await create("hooked", { title: "Hooked" });
		const proposed = await propose({
			agent: { title: "Tag and retitle" },
			operations: [
				{
					tool: "createDocument",
					summary: "Create a tag.",
					args: { collection: "tags", locale: "en", data: { name: "rolled" } },
				},
				...retitle("hooked", doc.id, "Hooked!").operations,
			],
		});

		expect(proposed.status).toBe("valid");

		const before = await tags();
		const result = await applyChangeSet(booted.payload, {
			id: "tx-lost-1",
			changeSet: (proposed as { changeSet: McpxChangeSet }).changeSet,
			user: reviewer,
		});

		const saved = async (): Promise<unknown> =>
			await booted.payload.findByID({
				collection: "hooked" as never,
				id: doc.id,
				overrideAccess: true,
			});

		expect(result).toMatchObject(ROLLBACK.result);
		expect(await tags()).toBe(before + ROLLBACK.tagsAdded);
		expect(await saved()).toMatchObject({ title: ROLLBACK.title });
	});

	it("widens scopes only on the change request, never the caller's", async () => {
		const probe = await create("probes", { title: "Probe" });
		const client = await createMcpxClient(booted.payload, {
			user: agent,
			scopes: ["read", "propose"],
			onPropose: sink,
		});

		seen.length = 0;

		try {
			await client.callTool({
				name: "proposeChanges",
				arguments: {
					title: "Retitle the probe",
					operations: retitle("probes", probe.id, "Probe!").operations,
				},
			});
			await client.callTool({
				name: "getDocument",
				arguments: { collection: "probes", id: probe.id },
			});
		} finally {
			await client.close();
		}

		expect(seen).toContainEqual({ phase: "propose", write: true });
		expect(seen.filter((entry) => entry.phase === undefined)).not.toEqual([]);
		expect(
			seen.filter((entry) => entry.phase === undefined && entry.write),
		).toEqual([]);
	});

	it("lets host access refuse by change phase", async () => {
		const doc = await create("gated", { title: "Gated" });

		// A row filter, so the collection stays reachable and the document decides.
		gate = ({ req }) =>
			mcpxOf(req)?.change?.phase === "propose"
				? { title: { not_equals: "Gated" } }
				: true;

		try {
			expect(await propose(retitle("gated", doc.id, "Gated!"))).toMatchObject({
				status: "refused",
				problems: [{ index: 0, reason: "forbidden" }],
			});
		} finally {
			gate = () => true;
		}
	});

	it("carries the proposer's principal into apply, with the approver as user", async () => {
		const doc = await create("gated", { title: "Principal" });
		const proposer = await seedConnection(booted.payload, {
			scopes: "read propose",
		});
		const principal = `connection:${String(proposer.connectionId)}`;
		const applied: { principal: string | undefined; user: unknown }[] = [];

		gate = ({ req }) => {
			const mcpx = mcpxOf(req);

			if (mcpx?.change?.phase !== "apply") {
				return true;
			}

			applied.push({ principal: mcpx.principal, user: req.user?.id });

			return mcpx.principal !== principal;
		};

		try {
			await createMcpClient(booted, proposer.key).call("proposeChanges", {
				title: "Retitle",
				operations: retitle("gated", doc.id, "Principal!").operations,
			});

			const changeSet = sets.at(-1)!;

			expect(changeSet.origin.principal).toBe(principal);
			expect(
				await applyChangeSet(booted.payload, {
					id: "principal-1",
					changeSet,
					user: reviewer,
				}),
			).toMatchObject({
				status: "failed",
				problems: [{ index: 0, reason: "forbidden" }],
			});
			expect(applied).toContainEqual({ principal, user: reviewer.id });

			gate = () => true;

			expect(
				await applyChangeSet(booted.payload, {
					id: "principal-2",
					changeSet,
					user: reviewer,
				}),
			).toMatchObject({ status: "applied" });
		} finally {
			gate = () => true;
		}
	});
});
