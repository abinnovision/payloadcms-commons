import { changeEnv, evaluateChangeSet } from "./evaluate.js";
import { CHANGE_SET_INPUT_SCHEMA } from "./protocol.js";
import { documentTitle, entityLabel } from "./render-value.js";
import { formatScopes } from "../scopes.js";
import { sameInstant } from "../tools/document.js";

import type { EvaluatedOperation } from "./evaluate.js";
import type {
	McpxChangeOperation,
	McpxChangeOrigin,
	McpxChangeProblem,
	McpxProposeResult,
} from "./protocol.js";
import type { NormalizedOptions } from "../options.js";
import type { McpxAllow, McpxUser } from "../types.js";
import type { Payload, PayloadRequest } from "payload";

const VERBS = {
	createDocument: "create",
	patchDocument: "update",
	deleteDocument: "delete",
	runAction: "run",
} as const;

const isoOf = (value: unknown): string | undefined =>
	typeof value === "string" || value instanceof Date
		? new Date(value).toISOString()
		: undefined;

/**
 * `Create Tag "press"; update Post "Spring launch"`, from the schema and the
 * documents only.
 */
export const changeSetTitle = (
	req: PayloadRequest,
	evaluated: readonly EvaluatedOperation[],
): string => {
	const parts = evaluated.map((entry) => {
		const label = entityLabel(entry.entity, req.i18n);
		const title = documentTitle(
			entry.entity.config,
			entry.operation.tool === "createDocument" ? entry.after : entry.before,
		);
		const id =
			entry.target?.kind === "collection" ? ` #${String(entry.target.id)}` : "";
		const subject = `${label}${title === undefined ? id : ` "${title}"`}`;

		return entry.action
			? `run ${entry.action.name} on ${subject}`
			: `${VERBS[entry.operation.tool]} ${subject}`;
	});
	const title = parts.join("; ");

	return `${title.charAt(0).toUpperCase()}${title.slice(1)}`;
};

/*
 * Pins every existing document to the `updatedAt` it was checked at. An
 * `expectedUpdatedAt` the agent sent that differs is stale.
 */
const pin = (
	entry: EvaluatedOperation,
): McpxChangeOperation | McpxChangeProblem => {
	const { operation, before } = entry;
	const updatedAt = isoOf(before["updatedAt"]);

	if (!entry.target || updatedAt === undefined) {
		return operation;
	}

	if (operation.tool === "runAction") {
		return { ...operation, base: { updatedAt } };
	}

	if (operation.tool === "createDocument") {
		return operation;
	}

	const expected = operation.args.expectedUpdatedAt;

	if (expected !== undefined && !sameInstant(expected, updatedAt)) {
		return {
			index: entry.index,
			reason: "stale",
			message: "The document changed since it was read.",
		};
	}

	const pinned = {
		...operation,
		args: { ...operation.args, expectedUpdatedAt: updatedAt },
	};

	return pinned as McpxChangeOperation;
};

const inputProblems = (error: {
	issues: readonly { path: readonly PropertyKey[]; message: string }[];
}): McpxChangeProblem[] =>
	error.issues.map((issue) => {
		const [first, second, ...rest] = issue.path;
		const index =
			first === "operations" && typeof second === "number" ? second : undefined;
		const path = (index === undefined ? issue.path : rest).join("/");

		return {
			...(index === undefined ? {} : { index }),
			reason: "invalid",
			message: path === "" ? issue.message : `/${path}: ${issue.message}`,
		};
	});

/**
 * Validates a change set for `user` without writing: the input shape, then
 * each op as the proposer under proposal scopes, then pins the documents and
 * builds the title. Calls no sink.
 */
export const proposeWith = async (
	payload: Payload,
	options: NormalizedOptions,
	args: {
		user: McpxUser;
		principal?: string | undefined;
		scopes: ReadonlySet<string>;
		allow?: McpxAllow | undefined;
		context?: Readonly<Record<string, string>> | undefined;
		locale?: string | null | undefined;
		fallbackLocale?: PayloadRequest["fallbackLocale"];
		input: unknown;
	},
): Promise<McpxProposeResult> => {
	const parsed = CHANGE_SET_INPUT_SCHEMA.safeParse(args.input);

	if (!parsed.success) {
		return { status: "refused", problems: inputProblems(parsed.error) };
	}

	if (!args.scopes.has("propose")) {
		return {
			status: "refused",
			problems: [
				{
					reason: "forbidden",
					message: 'Proposing needs the "propose" scope.',
				},
			],
		};
	}

	const env = await changeEnv(payload, options, {
		...args,
		change: { phase: "propose" },
	});
	const evaluation = await evaluateChangeSet(env, parsed.data.operations, {
		checkAccess: true,
	});

	if (evaluation.problems.length > 0) {
		return { status: "refused", problems: evaluation.problems };
	}

	const evaluated = evaluation.operations as EvaluatedOperation[];
	const pinned = evaluated.map(pin);
	const stale = pinned.filter(
		(entry): entry is McpxChangeProblem => "reason" in entry,
	);

	if (stale.length > 0) {
		return { status: "refused", problems: stale };
	}

	const { req } = env;
	const origin: McpxChangeOrigin = {
		...(args.principal === undefined ? {} : { principal: args.principal }),
		user: { collection: args.user.collection, id: args.user.id },
		scopes: formatScopes(args.scopes).split(" "),
		...(args.allow && { allow: args.allow }),
		locale: req.locale ?? null,
		fallbackLocale: req.fallbackLocale ?? null,
		proposedAt: new Date().toISOString(),
		...(args.context && { context: { ...args.context } }),
	};

	return {
		status: "valid",
		changeSet: {
			version: 1,
			title: changeSetTitle(req, evaluated),
			agent: parsed.data.agent,
			operations: pinned as McpxChangeOperation[],
			origin,
		},
	};
};
