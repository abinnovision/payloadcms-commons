import { createHash } from "node:crypto";
import {
	commitTransaction,
	initTransaction,
	killTransaction,
	ValidationError,
} from "payload";

import { changeEnv, changesFocalPoint, problemOf } from "./evaluate.js";
import { CHANGE_SET_SCHEMA } from "./protocol.js";
import { mapRefs } from "./refs.js";
import { CONNECTION_PRINCIPAL } from "../connections/collection.js";
import { resolveConnectionById } from "../connections/strategy.js";
import { findConnectionRow } from "../connections/tokens.js";
import { isToolVisible, toolInputSchema } from "../define-tool.js";
import { NO_SESSION, runTool } from "../endpoint/server.js";
import { leaseKvSlug, NO_REQ } from "../leases/lease.js";
import { parseResult } from "../result.js";
import { BUILTIN_TOOLS } from "../tools/builtin.js";
import {
	readDraft,
	resolveCollection,
	sameInstant,
} from "../tools/document.js";
import { reachableActions, slugsFor } from "../tools/shared.js";
import { applyPatchOperations } from "../write/patch.js";
import { buildWriteData } from "../write/write-data.js";

import type {
	McpxApplyResult,
	McpxAppliedOperation,
	McpxChangeFailureReason,
	McpxChangeOperation,
	McpxChangeProblem,
	McpxChangeSet,
} from "./protocol.js";
import type { DocumentId } from "../entity.js";
import type { NormalizedOptions } from "../options.js";
import type { McpxBuiltinEnv, McpxUser } from "../types.js";
import type { PatchOperation } from "../write/patch.js";
import type { Payload } from "payload";

const CLAIM_PREFIX = "mcpx-change-apply:";

class Failure extends Error {
	public constructor(public readonly problem: McpxChangeProblem) {
		super(problem.message);
	}
}

const fail = (
	reason: McpxChangeFailureReason,
	message: string,
	index?: number,
): never => {
	throw new Failure({
		...(index === undefined ? {} : { index }),
		reason,
		message,
	});
};

/*
 * Inserts the claim row for `id` under a unique key. `false` when the key is
 * taken. Without `req` the insert joins no transaction, so a rollback keeps
 * the claim.
 */
const claim = async (payload: Payload, id: string): Promise<boolean> => {
	const slug = leaseKvSlug(payload.config);

	if (slug === undefined) {
		throw new Error(
			"[payloadcms-mcpx] applyChangeSet needs Payload's database KV adapter.",
		);
	}

	try {
		await payload.db.create({
			collection: slug,
			data: {
				key: `${CLAIM_PREFIX}${createHash("sha256").update(id).digest("hex")}`,
				data: { claimedAt: new Date().toISOString() },
			},
			req: NO_REQ,
		});
	} catch (error) {
		if (error instanceof ValidationError) {
			return false;
		}

		throw error;
	}

	return true;
};

/*
 * The scopes the set applies with. An existing connection is checked again
 * and caps the stored scopes; a removed one, a strategy principal and a local
 * client fall back to them. Either way `propose` must remain.
 */
const applyScopes = async (
	payload: Payload,
	options: NormalizedOptions,
	changeSet: McpxChangeSet,
): Promise<string[]> => {
	const { principal, scopes, user } = changeSet.origin;
	let granted = [...scopes];

	if (principal?.startsWith(CONNECTION_PRINCIPAL)) {
		const id = principal.slice(CONNECTION_PRINCIPAL.length);

		if (await findConnectionRow(payload, id)) {
			const auth = await resolveConnectionById(payload, options, id);

			if (
				auth?.user.collection !== user.collection ||
				String(auth.user.id) !== String(user.id)
			) {
				fail(
					"forbidden",
					"The proposing connection no longer acts as its user.",
				);
			}

			granted = granted.filter((scope) => auth!.scopes.has(scope));
		}
	}

	if (!granted.includes("propose")) {
		fail("forbidden", 'The proposer no longer holds the "propose" scope.');
	}

	return granted;
};

const reasonOf = (data: Record<string, unknown>): McpxChangeFailureReason => {
	if ("updatedAt" in data) {
		return "stale";
	}

	if ([401, 403, 404].includes(data["status"] as number)) {
		return "forbidden";
	}

	return data["error"] === "Internal error" ? "error" : "invalid";
};

// Whether the approver's request reaches the op's collection or global at all.
const reaches = (
	env: McpxBuiltinEnv,
	operation: McpxChangeOperation,
): boolean => {
	const args = operation.args as Record<string, unknown>;
	const kind = typeof args["global"] === "string" ? "globals" : "collections";
	const slug = String(args["global"] ?? args["collection"]);

	switch (operation.tool) {
		case "patchDocument":
			return slugsFor(env, "write")[kind].includes(slug);
		case "createDocument":
			return slugsFor(env, "create").collections.includes(slug);
		case "deleteDocument":
			return slugsFor(env, "delete").collections.includes(slug);
		case "runAction":
			return reachableActions(env).some(
				(action) =>
					action.slug === slug &&
					action.kind === (kind === "globals" ? "global" : "collection") &&
					action.name === args["action"],
			);
	}
};

// Runs one op through its tool's handler and reads what it wrote.
const runOperation = async (
	env: McpxBuiltinEnv,
	operation: McpxChangeOperation,
	index: number,
	created: readonly (DocumentId | undefined)[],
): Promise<McpxAppliedOperation> => {
	const tool = BUILTIN_TOOLS.find(
		(candidate) => candidate.name === operation.tool,
	);

	if (!tool || !(await isToolVisible(tool, env)) || !reaches(env, operation)) {
		return fail("forbidden", "The approver may not do this.", index);
	}

	const args = mapRefs(operation.args, (ref) => {
		const id = created[ref];

		return (
			id ??
			fail("invalid", `Operation ${String(ref)} created no document.`, index)
		);
	});
	const parsed = toolInputSchema(tool, env).safeParse(args);

	if (!parsed.success) {
		return fail(
			"invalid",
			parsed.error.issues[0]?.message ?? "Invalid.",
			index,
		);
	}

	if (
		operation.tool === "runAction" &&
		"collection" in operation.args &&
		operation.args.id !== undefined
	) {
		if (!operation.base) {
			fail("invalid", "A document action needs its base.", index);
		}

		const doc = await readDraft(env, {
			target: {
				...resolveCollection(env, operation.args.collection, "read"),
				id: operation.args.id,
			},
			locale: undefined,
			privileged: true,
		});

		if (!sameInstant(doc["updatedAt"], operation.base!.updatedAt)) {
			fail("stale", "The document changed since it was proposed.", index);
		}
	}

	if (operation.tool === "patchDocument" && "collection" in operation.args) {
		const target = {
			...resolveCollection(env, operation.args.collection, "write"),
			id: operation.args.id,
		};
		const before = await readDraft(env, {
			target,
			locale: operation.args.locale,
			privileged: true,
		});
		const applied = applyPatchOperations(env.req.payload.config, {
			doc: before,
			patches: operation.args.patches as PatchOperation[],
			ref: target,
		});

		if (
			"next" in applied &&
			changesFocalPoint(
				target.config,
				before,
				buildWriteData(env.req.payload.config, target.config, applied.next),
			)
		) {
			fail("invalid", "Focal point changes cannot be applied.", index);
		}
	}

	const result = await runTool(tool, parsed.data, env, env.req, NO_SESSION);
	const data = parseResult(result);

	if (result.isError === true) {
		const message = data["error"];

		return fail(
			reasonOf(data),
			typeof message === "string" ? message : "Failed.",
			index,
		);
	}

	switch (operation.tool) {
		case "createDocument":
		case "patchDocument":
			return {
				tool: operation.tool,
				...(data["id"] === undefined ? {} : { id: data["id"] as DocumentId }),
				updatedAt: String(data["updatedAt"]),
				...(typeof data["adminUrl"] === "string"
					? { adminUrl: data["adminUrl"] }
					: {}),
			};
		case "deleteDocument":
			return { tool: "deleteDocument", id: operation.args.id };
		case "runAction":
			return { tool: "runAction" };
	}
};

/**
 * Applies `changeSet` once per `id`, as `user`, the approver, with the
 * proposer's principal and proposal scopes on the request. Every op runs in
 * one transaction through its tool's handler; the first failure rolls all of
 * them back.
 */
export const applyWith = async (
	payload: Payload,
	options: NormalizedOptions,
	args: { id: string; changeSet: McpxChangeSet; user: McpxUser },
): Promise<McpxApplyResult> => {
	if (typeof args.id !== "string" || args.id === "") {
		throw new TypeError("[payloadcms-mcpx] applyChangeSet needs an id.");
	}

	if (!(await claim(payload, args.id))) {
		return { status: "alreadyClaimed" };
	}

	const parsed = CHANGE_SET_SCHEMA.safeParse(args.changeSet);

	if (!parsed.success) {
		return {
			status: "failed",
			problems: [
				{ reason: "invalid", message: "The change set is malformed." },
			],
		};
	}

	const changeSet = parsed.data;
	const { operations, origin } = changeSet;
	let env: McpxBuiltinEnv | undefined;
	let txId: unknown;

	try {
		if (
			operations.length > 1 &&
			operations.some((operation) => operation.tool === "runAction")
		) {
			fail(
				"invalid",
				"runAction must be the only operation of its change set.",
			);
		}

		env = await changeEnv(payload, options, {
			user: args.user,
			principal: origin.principal,
			scopes: await applyScopes(payload, options, changeSet),
			allow: origin.allow,
			change: { phase: "apply", id: args.id },
			locale: origin.locale,
			fallbackLocale: origin.fallbackLocale,
		});

		const { req } = env;

		// An action commits on its own, so a lone action runs outside one.
		if (operations[0]?.tool !== "runAction") {
			if (await initTransaction(req)) {
				txId = req.transactionID;
			} else {
				// No transactions: the settled empty promise is dropped.
				delete req.transactionID;
			}

			if (operations.length > 1 && txId === undefined) {
				fail(
					"noTransactions",
					"The database has no transactions, so a change set may hold one operation only.",
				);
			}
		}

		const created: (DocumentId | undefined)[] = [];
		const applied: McpxAppliedOperation[] = [];

		for (const [index, operation] of operations.entries()) {
			// eslint-disable-next-line no-await-in-loop
			const result = await runOperation(env, operation, index, created);

			if (txId !== undefined && req.transactionID !== txId) {
				fail(
					"transactionLost",
					"The database rolled the change set back during this operation.",
					index,
				);
			}

			created.push("id" in result ? result.id : undefined);
			applied.push(result);
		}

		if (txId !== undefined) {
			await commitTransaction(req);
		}

		return { status: "applied", operations: applied };
	} catch (error) {
		if (env?.req.transactionID) {
			await killTransaction(env.req);
		}

		return {
			status: "failed",
			problems: [
				error instanceof Failure
					? error.problem
					: problemOf(payload, undefined, error),
			],
		};
	}
};
