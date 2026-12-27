import { z } from "zod";

import type { DocumentId } from "../entity.js";
import type { McpxErrorCode } from "../result.js";
import type { McpxScope } from "../scopes.js";
import type { McpxAllow } from "../types.js";
import type {
	CollectionSlug,
	GlobalSlug,
	JsonObject,
	PayloadRequest,
} from "payload";
import type { Operation } from "rfc6902";

/**
 * The id an earlier `createDocument` op creates. Only inside values, never as
 * a target id.
 */
export interface McpxChangeRef {
	$ref: `#${number}/id`;
}

/**
 * Written by the agent. Untrusted: shown as plain text, labelled as a claim.
 */
export interface McpxAgentText {
	title: string;
	rationale?: string;
	source?: {
		/**
		 * What the change set comes from, e.g. "email".
		 */
		kind: string;
		/**
		 * e.g. a message id.
		 */
		ref?: string;
		/**
		 * e.g. a subject line.
		 */
		label?: string;
		/**
		 * Shown as text, never as a link.
		 */
		url?: string;
	};
}

interface CollectionTarget {
	collection: CollectionSlug;
	id: DocumentId;
}

interface GlobalTarget {
	global: GlobalSlug;
}

/**
 * A builtin tool call with that tool's own args. `summary` is untrusted.
 */
export type McpxChangeOperation =
	| {
			tool: "patchDocument";
			summary: string;
			args: (CollectionTarget | GlobalTarget) & {
				locale?: string;
				patches: readonly Operation[];
				/**
				 * Set by propose in a stored set.
				 */
				expectedUpdatedAt?: string;
			};
	  }
	| {
			tool: "createDocument";
			summary: string;
			args: { collection: CollectionSlug; locale?: string; data: JsonObject };
	  }
	| {
			tool: "deleteDocument";
			summary: string;
			args: CollectionTarget & {
				/**
				 * Set by propose in a stored set.
				 */
				expectedUpdatedAt?: string;
			};
	  }
	| {
			tool: "runAction";
			summary: string;
			args: ({ collection: CollectionSlug; id?: DocumentId } | GlobalTarget) & {
				action: string;
				locale?: string;
				args?: JsonObject;
			};
			/**
			 * Document actions only, captured by propose, checked by apply.
			 */
			base?: { updatedAt: string };
	  };

export type McpxChangeTool = McpxChangeOperation["tool"];

/**
 * Stamped by mcpx. Trusted as far as the consumer's store is.
 */
export interface McpxChangeOrigin {
	/**
	 * `connection:<id>` or a strategy principal; unset for `createMcpxClient`
	 * and `proposeChangeSet`.
	 */
	principal?: string;
	user: { collection: CollectionSlug; id: DocumentId };
	/**
	 * Granted, implications expanded.
	 */
	scopes: readonly McpxScope[];
	allow?: McpxAllow;
	locale: string | null;
	fallbackLocale: Exclude<PayloadRequest["fallbackLocale"], undefined>;
	/**
	 * ISO timestamp.
	 */
	proposedAt: string;
	/**
	 * From the in-process caller, e.g. `{ emailId }`.
	 */
	context?: Readonly<Record<string, string>>;
}

export interface McpxChangeSet {
	version: 1;
	/**
	 * Deterministic, built at propose from the schema and the documents.
	 */
	title: string;
	agent: McpxAgentText;
	operations: readonly McpxChangeOperation[];
	origin: McpxChangeOrigin;
}

/**
 * What an agent or direct caller submits. `base` and `expectedUpdatedAt` are
 * set by propose.
 */
export interface McpxChangeSetInput {
	agent: McpxAgentText;
	operations: readonly McpxChangeOperation[];
}

export type McpxChangeFailureReason = Extract<
	McpxErrorCode,
	| "forbidden"
	| "invalid"
	| "stale"
	| "internal"
	| "noTransactions"
	| "transactionLost"
>;

export interface McpxChangeProblem {
	/**
	 * Unset for set-level problems.
	 */
	index?: number;
	reason: McpxChangeFailureReason;
	message: string;
}

export type McpxProposeResult =
	| { status: "refused"; problems: readonly McpxChangeProblem[] }
	| { status: "valid"; changeSet: McpxChangeSet };

/**
 * Per op, in set order.
 */
export type McpxAppliedOperation =
	| {
			tool: "createDocument" | "patchDocument";
			id?: DocumentId;
			updatedAt: string;
			adminUrl?: string;
	  }
	| { tool: "deleteDocument"; id: DocumentId }
	| {
			tool: "runAction";
			/**
			 * The action's JSON answer, `null` for an empty one.
			 */
			result: unknown;
	  };

export type McpxApplyResult =
	/**
	 * This id was claimed before; nothing ran.
	 */
	| { status: "alreadyClaimed" }
	| { status: "applied"; operations: readonly McpxAppliedOperation[] }
	/**
	 * The set did not complete. Writes in its transaction were rolled back; an
	 * action that ran, or a write outside a transaction, may remain.
	 */
	| { status: "failed"; problems: readonly McpxChangeProblem[] };

/**
 * Stamped on `req.context.mcpx.change` while mcpx validates, describes or
 * applies a change set.
 */
export type McpxChangePhase =
	{ phase: "apply"; id: string } | { phase: "describe" } | { phase: "propose" };

/**
 * Receives a valid change set and returns the id it is stored under, unique
 * per proposal. Called once, with the request of the tool call. Throw a public
 * `APIError` other than a `ValidationError` to refuse the set: its message
 * reaches the agent.
 */
export type McpxOnPropose = (
	changeSet: McpxChangeSet,
	ctx: { req: PayloadRequest },
) => Promise<{ id: string }>;

/**
 * The tools a change set may call.
 */
export const CHANGE_TOOLS = [
	"patchDocument",
	"createDocument",
	"deleteDocument",
	"runAction",
] as const satisfies readonly McpxChangeTool[];

export const OPERATIONS_LIMIT = 50;

const REF_PATTERN = /^#\d+\/id$/;

// Every object with a `$ref` key must be exactly a reference.
const badRef = (value: unknown): boolean => {
	if (Array.isArray(value)) {
		return value.some(badRef);
	}

	if (typeof value !== "object" || value === null) {
		return false;
	}

	if (Object.hasOwn(value, "$ref")) {
		const ref: unknown = (value as Record<string, unknown>)["$ref"];

		return (
			Object.keys(value).length !== 1 ||
			typeof ref !== "string" ||
			!REF_PATTERN.test(ref)
		);
	}

	return Object.values(value).some(badRef);
};

const AGENT_SCHEMA = z.strictObject({
	title: z.string().min(1).max(200),
	rationale: z.string().max(4000).optional(),
	source: z
		.strictObject({
			kind: z.string().min(1).max(40),
			ref: z.string().max(500).optional(),
			label: z.string().max(200).optional(),
			url: z.string().max(2000).optional(),
		})
		.optional(),
});

const operationSchema = <Shape extends z.ZodRawShape>(extra: Shape) =>
	z
		.strictObject({
			tool: z.enum(CHANGE_TOOLS),
			summary: z.string().min(1).max(500),
			args: z.record(z.string(), z.unknown()),
			...extra,
		})
		.refine((operation) => !badRef((operation as { args: unknown }).args), {
			message: 'A "$ref" must be exactly {"$ref":"#<index>/id"}.',
			path: ["args"],
		});

const operationsSchema = <T extends z.ZodType>(operation: T) =>
	z.array(operation).min(1).max(OPERATIONS_LIMIT);

/**
 * What `proposeChangeSet` accepts: agent text and up to 50 operations, without
 * the fields propose sets.
 */
export const CHANGE_SET_INPUT_SCHEMA = z.strictObject({
	agent: AGENT_SCHEMA,
	operations: operationsSchema(operationSchema({})),
}) as unknown as z.ZodType<McpxChangeSetInput>;

/**
 * A stored change set, version 1. Tool arguments are checked against the tool
 * itself when the set is applied.
 */
export const CHANGE_SET_SCHEMA = z.strictObject({
	version: z.literal(1),
	title: z.string().min(1).max(4000),
	agent: AGENT_SCHEMA,
	operations: operationsSchema(
		operationSchema({
			base: z.strictObject({ updatedAt: z.string() }).optional(),
		}),
	),
	origin: z.strictObject({
		principal: z.string().optional(),
		user: z.strictObject({
			collection: z.string(),
			id: z.union([z.string(), z.number()]),
		}),
		scopes: z.array(z.string()),
		allow: z
			.strictObject({
				collections: z.array(z.string()).optional(),
				globals: z.array(z.string()).optional(),
			})
			.optional(),
		locale: z.string().nullable(),
		fallbackLocale: z.union([
			z.string(),
			z.array(z.string()),
			z.literal(false),
			z.null(),
		]),
		proposedAt: z.string(),
		context: z.record(z.string(), z.string()).optional(),
	}),
}) as unknown as z.ZodType<McpxChangeSet>;

/**
 * `value` as a stored change set, version 1. Throws an `Error` that lists
 * every problem where it is not one.
 */
export const parseChangeSet = (value: unknown): McpxChangeSet => {
	const result = CHANGE_SET_SCHEMA.safeParse(value);

	if (!result.success) {
		throw new Error(
			`[payloadcms-mcpx] Invalid change set: ${z.prettifyError(result.error)}`,
		);
	}

	return result.data;
};
