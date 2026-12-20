import { APIError, Forbidden, NotFound } from "payload";
import { z } from "zod";

import { mcpxReadRequest } from "./read-request.js";
import {
	idSchema,
	localeShape,
	reachableActions,
	stringEnum,
} from "./shared.js";
import { allowsDocument } from "../access.js";
import {
	actionRequest,
	actionResult,
	validateActionArgs,
} from "../actions/invoke.js";
import { defineBuiltinTool } from "../define-tool.js";
import { errorResult } from "../result.js";

import type { DocumentId } from "../entity.js";
import type { McpxBuiltinEnv } from "../types.js";

const DESCRIPTION = `Runs an action of a collection or global: an endpoint of the CMS that does more than a write, such as a translation or a rebuild. listCapabilities lists the actions per collection and global, and describeSchema with "action" describes its "args". A document action needs "id"; other actions take none. Writes an action makes are saved as drafts on entities with drafts enabled; on entities without drafts they go live immediately.`;

interface RunActionArgs {
	collection?: string | undefined;
	global?: string | undefined;
	action: string;
	id?: DocumentId | undefined;
	locale?: string | undefined;
	args?: Record<string, unknown> | undefined;
}

const unique = (values: string[]): string[] => [...new Set(values)];

// Like `entityShape`, over the entities with an action this request may run.
const actionEntityShape = (env: McpxBuiltinEnv): z.ZodRawShape => {
	const actions = reachableActions(env);
	const slugs = (kind: "collection" | "global"): string[] =>
		unique(
			actions
				.filter((action) => action.kind === kind)
				.map((action) => action.slug),
		);
	const collections = slugs("collection");
	const globals = slugs("global");

	if (globals.length === 0) {
		return { collection: stringEnum(collections) };
	}

	if (collections.length === 0) {
		return { global: stringEnum(globals) };
	}

	return {
		collection: stringEnum(collections).optional(),
		global: stringEnum(globals).optional().describe('Instead of "collection".'),
	};
};

/**
 * Calls the endpoint's handler in process with a request derived from this
 * one, so it runs as the same user under the same draft guard. The arguments
 * are checked against the action's fields before the handler is called.
 */
export const runAction = defineBuiltinTool<z.ZodRawShape, RunActionArgs>({
	name: "runAction",
	description: DESCRIPTION,
	annotations: {
		readOnlyHint: false,
		destructiveHint: true,
		openWorldHint: true,
	},
	available: (env) => reachableActions(env).length > 0,
	inputSchema: (env) => ({
		...actionEntityShape(env),
		action: stringEnum(
			unique(reachableActions(env).map((action) => action.name)),
		),
		id: idSchema
			.optional()
			.describe("Required for a document action, omitted otherwise."),
		...localeShape(env, {
			required: false,
			description: "The request locale the action runs in.",
		}),
		args: z
			.record(z.string(), z.unknown())
			.optional()
			.describe(
				'The action\'s arguments, as describeSchema with "action" lists them.',
			),
	}),
	handler: async ({ args, env }) => {
		const { collection, global, id } = args;

		if (collection !== undefined && global !== undefined) {
			throw new APIError(
				'Pass either "collection" or "global", not both.',
				400,
			);
		}

		const slug = collection ?? global;
		const kind = collection === undefined ? "global" : "collection";

		if (slug === undefined) {
			throw new APIError('One of "collection" or "global" is required.', 400);
		}

		const action = reachableActions(env).find(
			(candidate) =>
				candidate.kind === kind &&
				candidate.slug === slug &&
				candidate.name === args.action,
		);

		if (!action) {
			throw new APIError(
				`The ${kind} "${slug}" has no action "${args.action}" this connection may run. Call listCapabilities to see its actions.`,
				400,
			);
		}

		if (action.scope === "document" && id === undefined) {
			throw new APIError(
				`Action "${action.name}" runs on one document, so "id" is required.`,
				400,
			);
		}

		if (action.scope !== "document" && id !== undefined) {
			throw new APIError(
				`Action "${action.name}" does not run on one document, so "id" must be omitted.`,
				400,
			);
		}

		if (id !== undefined) {
			const doc = await env.req.payload.findByID({
				collection: action.slug,
				id,
				req: mcpxReadRequest(env),
				depth: 0,
				overrideAccess: false,
				disableErrors: true,
				select: { id: true },
			});

			if (!doc) {
				throw new NotFound(env.req.t);
			}
		}

		if (!(await allowsDocument(env.req, { kind, slug, id }, action.requires))) {
			throw new Forbidden(env.req.t);
		}

		const input = args.args ?? {};
		const req = actionRequest(env.req, action, input, {
			id,
			locale: args.locale,
		});
		const problems = await validateActionArgs(req, action, input, id);

		if (problems.length > 0) {
			return errorResult("The action was not run.", { problems });
		}

		try {
			return await actionResult(await action.handler(req));
		} catch (error) {
			if (!(error instanceof APIError && error.isPublic)) {
				env.req.payload.logger.error({
					err: error,
					action: action.name,
					[action.kind]: action.slug,
					msg: "[payloadcms-mcpx] Action failed.",
				});
			}

			throw error;
		}
	},
});
