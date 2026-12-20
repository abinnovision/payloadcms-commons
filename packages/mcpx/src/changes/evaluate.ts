import { APIError, initTransaction, killTransaction } from "payload";

import { mapRefs, refPlaceholder, refsIn } from "./refs.js";
import { allowsDocument } from "../access.js";
import { validateActionArgs } from "../actions/invoke.js";
import { isToolVisible, toolInputSchema } from "../define-tool.js";
import { actAs } from "../endpoint/handler.js";
import { codeOf, reasonOfCode } from "../error-code.js";
import { isPlainObject } from "../guards.js";
import { createLocalRequest } from "../request.js";
import { validateWriteValue } from "../schema/index.js";
import { proposalScopes } from "../scopes.js";
import { BUILTIN_TOOLS } from "../tools/builtin.js";
import {
	globalConfig,
	readDraft,
	resolveCollection,
	resolveDocument,
} from "../tools/document.js";
import { localeOf, reachableActions } from "../tools/shared.js";
import { focalPointWrite } from "../upload/focal-point.js";
import { applyPatchOperations } from "../write/patch.js";
import { withTrashIntent } from "../write/publish-intent.js";
import { buildWriteData } from "../write/write-data.js";

import type {
	McpxChangeFailureReason,
	McpxChangeOperation,
	McpxChangePhase,
	McpxChangeProblem,
} from "./protocol.js";
import type { McpxAction } from "../action.js";
import type { DocumentId, DocumentRef, ResolvedEntity } from "../entity.js";
import type { NormalizedOptions } from "../options.js";
import type { McpxAllow, McpxBuiltinEnv, McpxUser } from "../types.js";
import type { PatchOperation } from "../write/patch.js";
import type {
	Payload,
	PayloadRequest,
	SanitizedCollectionConfig,
} from "payload";

/**
 * One operation checked in memory: the entity, the existing document where
 * there is one, and the document before and after the write.
 */
export interface EvaluatedOperation {
	index: number;
	operation: McpxChangeOperation;
	entity: ResolvedEntity;
	target?: DocumentRef;
	locale: string | undefined;
	before: Record<string, unknown>;
	after: Record<string, unknown>;
	action?: McpxAction;
}

export interface Evaluation {
	problems: McpxChangeProblem[];
	/**
	 * Per op, `undefined` where the op has a problem.
	 */
	operations: (EvaluatedOperation | undefined)[];
}

/**
 * A fresh local request acting as `user` with `change` stamped, its scopes
 * widened by {@link proposalScopes}, and the env its tools would see. Uploads
 * are off, so no write reaches a file.
 */
export const changeEnv = async (
	payload: Payload,
	options: NormalizedOptions,
	args: {
		user: McpxUser;
		principal?: string | undefined;
		scopes: Iterable<string>;
		allow?: McpxAllow | undefined;
		change: McpxChangePhase;
		locale?: string | null | undefined;
		fallbackLocale?: PayloadRequest["fallbackLocale"];
	},
): Promise<McpxBuiltinEnv> => {
	const req = await createLocalRequest(payload, args.user);

	if (args.locale) {
		req.locale = args.locale;
	}

	if (args.fallbackLocale !== undefined) {
		req.fallbackLocale = args.fallbackLocale;
	}

	const env = await actAs(req, options, args.user, {
		...(args.principal === undefined ? {} : { principal: args.principal }),
		scopes: proposalScopes(args.scopes),
		...(args.allow && { allow: args.allow }),
		change: args.change,
	});

	return { ...env, uploads: false };
};

/**
 * Whether the database runs transactions: begins one on a fresh request and
 * rolls it back.
 */
export const supportsTransactions = async (
	payload: Payload,
	user: McpxUser,
): Promise<boolean> => {
	const req = await createLocalRequest(payload, user);
	const owns = await initTransaction(req);

	if (owns) {
		await killTransaction(req);
	}

	return owns;
};

class Refusal extends Error {
	public constructor(
		public readonly reason: McpxChangeFailureReason,
		message: string,
	) {
		super(message);
	}
}

const invalid = (message: string): never => {
	throw new Refusal("invalid", message);
};

const forbidden = (message = "The user may not do this."): never => {
	throw new Refusal("forbidden", message);
};

/**
 * The problem an error raised while checking op `index` stands for.
 */
export const problemOf = (
	payload: Payload,
	index: number | undefined,
	error: unknown,
): McpxChangeProblem => {
	const at = index === undefined ? {} : { index };

	if (error instanceof Refusal) {
		return { ...at, reason: error.reason, message: error.message };
	}

	const reason = reasonOfCode(codeOf(error));

	if (reason === "forbidden") {
		return {
			...at,
			reason,
			message: "The document is unknown or the user may not do this.",
		};
	}

	if (error instanceof APIError && error.isPublic) {
		return { ...at, reason, message: error.message };
	}

	payload.logger.error({
		err: error,
		msg: "[payloadcms-mcpx] A change set failed.",
	});

	return { ...at, reason: "internal", message: "Internal error" };
};

/**
 * What op `operation` writes to, as a key two ops on one document share.
 * `undefined` for a create or a collection action.
 */
export const targetKey = (
	operation: McpxChangeOperation,
): string | undefined => {
	const args = operation.args as Record<string, unknown>;

	if (operation.tool === "createDocument") {
		return undefined;
	}

	if (typeof args["global"] === "string") {
		return `global:${args["global"]}`;
	}

	const { id } = args;

	return typeof id === "string" || typeof id === "number"
		? `collection:${String(args["collection"])}:${String(id)}`
		: undefined;
};

// An exposed entity, without the request's slug lists: describe runs as the reviewer.
const exposedEntity = (
	env: McpxBuiltinEnv,
	args: Record<string, unknown>,
): ResolvedEntity => {
	const { collection, global } = args;

	if (typeof collection === "string") {
		const config = env.req.payload.collections[collection]?.config;

		if (
			config &&
			env.exposure.collections.some((entity) => entity.slug === collection)
		) {
			return { kind: "collection", slug: collection, config };
		}
	}

	if (typeof global === "string") {
		const config = globalConfig(env.req.payload, global);

		if (
			config &&
			env.exposure.globals.some((entity) => entity.slug === global)
		) {
			return { kind: "global", slug: global, config };
		}
	}

	return invalid("The collection or global is not exposed.");
};

const documentOf = (
	entity: ResolvedEntity,
	id: unknown,
): DocumentRef | undefined =>
	entity.kind === "global"
		? entity
		: typeof id === "string" || typeof id === "number"
			? { ...entity, id }
			: undefined;

/*
 * Whether `data` moves the focal point of a document. A re-crop writes files
 * outside the transaction, so a change set never carries one.
 */
export const changesFocalPoint = (
	config: SanitizedCollectionConfig,
	current: Record<string, unknown>,
	data: Record<string, unknown>,
): boolean => {
	const write = focalPointWrite(config, current, data);

	return "problems" in write || write.focalPoint !== undefined;
};

interface Check {
	env: McpxBuiltinEnv;
	/**
	 * Propose: the tool's schema, the request's slugs and Payload access as
	 * the proposer. Describe skips them and reads privileged.
	 */
	checkAccess: boolean;
}

const evaluatePatch = async (
	{ env, checkAccess }: Check,
	args: Record<string, unknown>,
	entityOf: () => ResolvedEntity,
) => {
	const { config } = env.req.payload;
	const target = checkAccess
		? resolveDocument(env, args, "write")
		: documentOf(entityOf(), args["id"]);

	if (!target) {
		return invalid('"id" is required for a collection document.');
	}

	const locale = localeOf(env, args["locale"] as string | undefined);
	const before = await readDraft(env, {
		target,
		locale,
		privileged: !checkAccess,
	});
	const applied = applyPatchOperations(config, {
		doc: before,
		patches: args["patches"] as PatchOperation[],
		ref: target,
	});

	if ("problems" in applied) {
		return invalid(applied.problems.join(" "));
	}

	const data = buildWriteData(config, target.config, applied.next);

	if (
		target.kind === "collection" &&
		changesFocalPoint(target.config, before, data)
	) {
		invalid("Focal point changes cannot be proposed.");
	}

	if (checkAccess && !(await allowsDocument(env.req, target, "update", data))) {
		forbidden();
	}

	return { entity: target, target, locale, before, after: applied.next };
};

const evaluateCreate = async (
	{ env, checkAccess }: Check,
	args: Record<string, unknown>,
	entityOf: () => ResolvedEntity,
) => {
	const slug = String(args["collection"]);
	const data = args["data"];

	if (
		env.exposure.collections.some(
			(entity) => entity.slug === slug && entity.isUpload,
		)
	) {
		invalid(`Documents in "${slug}" are files and cannot be proposed.`);
	}

	const entity = checkAccess
		? resolveCollection(env, slug, "create")
		: entityOf();

	if (entity.kind !== "collection" || !isPlainObject(data)) {
		return invalid('"data" must be an object.');
	}

	if (Object.hasOwn(data, "id")) {
		invalid("/id: Payload assigns the id; it cannot be supplied.");
	}

	const problems = validateWriteValue(
		env.req.payload.config,
		{
			pointer: "",
			resolution: { fields: entity.config.flattenedFields, prefix: [] },
		},
		data,
	);

	if (problems.length > 0) {
		invalid(problems.join(" "));
	}

	if (changesFocalPoint(entity.config, {}, data)) {
		invalid("Focal point changes cannot be proposed.");
	}

	if (checkAccess && !(await allowsDocument(env.req, entity, "create", data))) {
		forbidden();
	}

	return {
		entity,
		locale: localeOf(env, args["locale"] as string | undefined),
		before: {},
		after: data,
	};
};

const evaluateDelete = async (
	{ env, checkAccess }: Check,
	args: Record<string, unknown>,
	entityOf: () => ResolvedEntity,
) => {
	const entity = checkAccess
		? resolveCollection(env, String(args["collection"]), "delete")
		: entityOf();
	const target = documentOf(entity, args["id"]);

	if (target?.kind !== "collection") {
		return invalid('"id" is required.');
	}

	const before = await readDraft(env, {
		target,
		locale: undefined,
		trash: true,
		privileged: !checkAccess,
	});

	if (before["deletedAt"]) {
		invalid("The document is already in the trash.");
	}

	if (checkAccess) {
		const deletedAt = new Date().toISOString();
		const allowed =
			(await allowsDocument(env.req, target, "delete")) &&
			(!target.config.trash ||
				(await allowsDocument(
					env.req,
					target,
					"update",
					withTrashIntent({ deletedAt }),
				)));

		if (!allowed) {
			forbidden();
		}
	}

	return { entity: target, target, locale: undefined, before, after: {} };
};

const evaluateAction = async (
	{ env, checkAccess }: Check,
	args: Record<string, unknown>,
	entityOf: () => ResolvedEntity,
) => {
	const entity = entityOf();
	const { id } = args;
	const action = (
		checkAccess ? reachableActions(env) : env.exposure.actions
	).find(
		(candidate) =>
			candidate.kind === entity.kind &&
			candidate.slug === entity.slug &&
			candidate.name === args["action"],
	);

	if (!action) {
		return forbidden(
			`The ${entity.kind} "${entity.slug}" has no action "${String(args["action"])}" this connection may run.`,
		);
	}

	if ((action.scope === "document") !== (id !== undefined)) {
		invalid(
			action.scope === "document"
				? `Action "${action.name}" runs on one document, so "id" is required.`
				: `Action "${action.name}" does not run on one document, so "id" must be omitted.`,
		);
	}

	const target = documentOf(entity, id);
	const before =
		target && id !== undefined
			? await readDraft(env, {
					target,
					locale: undefined,
					privileged: !checkAccess,
				})
			: {};
	const input = isPlainObject(args["args"]) ? args["args"] : {};
	const problems = await validateActionArgs(
		env.req,
		action,
		input,
		id as DocumentId | undefined,
	);

	if (problems.length > 0) {
		invalid(problems.join(" "));
	}

	if (
		checkAccess &&
		!(await allowsDocument(
			env.req,
			{ kind: entity.kind, slug: entity.slug, id: id as DocumentId },
			action.requires,
		))
	) {
		forbidden();
	}

	return {
		entity,
		...(target && id !== undefined ? { target } : {}),
		locale: args["locale"] as string | undefined,
		before,
		after: before,
		action,
	};
};

const EVALUATORS = {
	patchDocument: evaluatePatch,
	createDocument: evaluateCreate,
	deleteDocument: evaluateDelete,
	runAction: evaluateAction,
};

/**
 * The rules that refuse a set as a whole before any op is checked: two ops
 * on one document, a reference not pointing back at a create, `file`, and
 * `runAction` next to another op.
 */
export const setProblems = (
	operations: readonly McpxChangeOperation[],
): McpxChangeProblem[] => {
	const problems: McpxChangeProblem[] = [];
	const seen = new Set<string>();

	for (const [index, operation] of operations.entries()) {
		const add = (message: string) =>
			problems.push({ index, reason: "invalid", message });
		const key = targetKey(operation);

		if (!(operation.tool in EVALUATORS)) {
			add(`${operation.tool} cannot be proposed.`);
		}

		if (key !== undefined && seen.has(key)) {
			add("Each document may appear in one operation only.");
		}

		if (key !== undefined) {
			seen.add(key);
		}

		if (Object.hasOwn(operation.args, "file")) {
			add("Files cannot be proposed.");
		}

		if (operation.tool === "runAction" && operations.length > 1) {
			add("runAction must be the only operation of its change set.");
		}

		for (const ref of refsIn(operation.args)) {
			if (ref >= index || operations[ref]?.tool !== "createDocument") {
				add(
					`{"$ref":"#${String(ref)}/id"} must point at an earlier createDocument operation.`,
				);
			}
		}
	}

	return problems;
};

/**
 * Checks every op of a set in memory, writing nothing. References are
 * replaced by a placeholder of the created collection's id type. With
 * `checkAccess`, as at propose, each op must pass its tool's schema and
 * Payload access as the request's user, and a multi-op set needs a database
 * with transactions.
 */
export const evaluateChangeSet = async (
	env: McpxBuiltinEnv,
	operations: readonly McpxChangeOperation[],
	options: { checkAccess: boolean },
): Promise<Evaluation> => {
	const { req } = env;
	const { payload } = req;
	const problems = options.checkAccess ? setProblems(operations) : [];

	if (problems.length > 0) {
		return { problems, operations: [] };
	}

	if (
		options.checkAccess &&
		operations.length > 1 &&
		req.user &&
		!(await supportsTransactions(payload, req.user))
	) {
		return {
			problems: [
				{
					reason: "noTransactions",
					message:
						"The database has no transactions, so a change set may hold one operation only.",
				},
			],
			operations: [],
		};
	}

	const evaluated: (EvaluatedOperation | undefined)[] = [];

	for (const [index, operation] of operations.entries()) {
		try {
			const raw = mapRefs(operation.args, (ref) =>
				refPlaceholder(
					payload,
					String(operations[ref]?.args["collection" as never]),
					ref,
				),
			) as Record<string, unknown>;
			let args = raw;

			if (options.checkAccess) {
				const tool = BUILTIN_TOOLS.find(
					(candidate) => candidate.name === operation.tool,
				);

				// eslint-disable-next-line no-await-in-loop
				if (!tool || !(await isToolVisible(tool, env))) {
					forbidden(`This connection may not propose ${operation.tool}.`);
				}

				const parsed = toolInputSchema(tool!, env).safeParse(raw);

				if (!parsed.success) {
					invalid(
						parsed.error.issues
							.map(
								(issue) =>
									`${issue.path.length > 0 ? `/${issue.path.join("/")}: ` : ""}${issue.message}`,
							)
							.join(" "),
					);
				}

				args = parsed.data as Record<string, unknown>;
			}

			// eslint-disable-next-line no-await-in-loop
			const result = await EVALUATORS[operation.tool](
				{ env, checkAccess: options.checkAccess },
				args,
				() => exposedEntity(env, args),
			);

			evaluated.push({ index, operation, ...result });
		} catch (error) {
			evaluated.push(undefined);
			problems.push(problemOf(payload, index, error));
		}
	}

	return { problems, operations: evaluated };
};
