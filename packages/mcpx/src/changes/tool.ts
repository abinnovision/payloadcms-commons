import { APIError, ValidationError } from "payload";
import { z } from "zod";

import { describeWith } from "./describe.js";
import { changeEnv } from "./evaluate.js";
import { proposeWith } from "./propose.js";
import { CHANGE_TOOLS, OPERATIONS_LIMIT } from "./protocol.js";
import { isToolVisible, toolInputSchema } from "../define-tool.js";
import { toToolError } from "../endpoint/errors.js";
import { jsonResult, toolError } from "../result.js";
import { hasScope } from "../scopes.js";
import { BUILTIN_TOOLS } from "../tools/builtin.js";
import { slugEnum } from "../tools/shared.js";

import type { McpxChangeTool } from "./protocol.js";
import type { NormalizedOptions } from "../options.js";
import type { McpxAnyTool, McpxToolEnv } from "../types.js";
import type { PayloadRequest } from "payload";

/*
 * What each change tool's arguments look like under proposal scopes, per MCP
 * request. Filled by `prepare`, which runs before access, description and
 * input schema.
 */
const proposable = new WeakMap<
	PayloadRequest,
	{ tool: McpxChangeTool; schema: z.ZodObject }[]
>();

const proposableTools = async (
	env: McpxToolEnv,
	options: NormalizedOptions,
): Promise<{ tool: McpxChangeTool; schema: z.ZodObject }[]> => {
	const { req } = env;
	const mcpx = req.context.mcpx;

	if (!req.user || !mcpx || !hasScope(req, "propose")) {
		return [];
	}

	const proposal = await changeEnv(req.payload, options, {
		user: req.user,
		principal: mcpx.principal,
		scopes: mcpx.scopes,
		allow: mcpx.allow,
		change: { phase: "propose" },
	});
	const found: { tool: McpxChangeTool; schema: z.ZodObject }[] = [];

	for (const name of CHANGE_TOOLS) {
		const tool = BUILTIN_TOOLS.find((candidate) => candidate.name === name);

		// eslint-disable-next-line no-await-in-loop
		if (tool && (await isToolVisible(tool, proposal))) {
			found.push({ tool: name, schema: toolInputSchema(tool, proposal) });
		}
	}

	return found;
};

const DESCRIPTION = `Proposes related writes as one change set for a person to review. Nothing is written now. Each operation names a write tool and takes that tool's arguments. To use the id of a document an earlier operation creates, write {"$ref":"#0/id"} where the id goes. Give the set a title and each operation a summary, in plain words for the reviewer. Each document may appear in one operation only. With dryRun the set is checked and described but not submitted.`;

const describeTools = (
	tools: { tool: McpxChangeTool; schema: z.ZodObject }[],
): string =>
	tools
		.map(
			({ tool, schema }) =>
				`${tool} args: ${JSON.stringify(z.toJSONSchema(schema, { unrepresentable: "any" }))}`,
		)
		.join("\n\n");

/**
 * The `proposeChanges` tool: visible where the request holds `propose` and
 * reaches an entity under proposal scopes. Validates the set as the caller,
 * then hands it to the client's sink or the plugin's, once.
 */
export const createProposeChangesTool = (
	options: NormalizedOptions,
): McpxAnyTool => ({
	name: "proposeChanges",
	description: (env) =>
		`${DESCRIPTION}\n\n${describeTools(proposable.get(env.req) ?? [])}`,
	annotations: {
		readOnlyHint: false,
		destructiveHint: false,
		idempotentHint: false,
		openWorldHint: false,
	},
	prepare: async (env) => {
		proposable.set(env.req, await proposableTools(env, options));
	},
	access: ({ req }) => (proposable.get(req)?.length ?? 0) > 0,
	inputSchema: (env) => ({
		title: z.string().describe("What the change set does, for the reviewer."),
		rationale: z
			.string()
			.optional()
			.describe("Why, in plain words. Shown to the reviewer as your claim."),
		source: z
			.strictObject({
				kind: z.string().describe('What prompted the change, e.g. "email".'),
				ref: z.string().optional(),
				label: z.string().optional(),
				url: z.string().optional(),
			})
			.optional(),
		operations: z
			.array(
				z.strictObject({
					tool: slugEnum(
						(proposable.get(env.req) ?? []).map(({ tool }) => tool),
					),
					args: z.record(z.string(), z.unknown()),
					summary: z.string().describe("What this operation does."),
				}),
			)
			.min(1)
			.max(OPERATIONS_LIMIT),
		dryRun: z.boolean().optional(),
	}),
	handler: async ({ args, env }) => {
		const { req } = env;
		const mcpx = req.context.mcpx;
		const input = args as unknown as {
			title: string;
			rationale?: string;
			source?: { kind: string; ref?: string; label?: string; url?: string };
			operations: { tool: string; args: object; summary: string }[];
			dryRun?: boolean;
		};

		if (!req.user || !mcpx) {
			return toolError(
				"forbidden",
				"Proposing needs an authenticated MCP request.",
			);
		}

		const result = await proposeWith(req.payload, options, {
			user: req.user,
			principal: mcpx.principal,
			scopes: mcpx.scopes,
			allow: mcpx.allow,
			context: mcpx.context,
			locale: req.locale ?? null,
			fallbackLocale: req.fallbackLocale,
			input: {
				agent: {
					title: input.title,
					...(input.rationale === undefined
						? {}
						: { rationale: input.rationale }),
					...(input.source === undefined ? {} : { source: input.source }),
				},
				operations: input.operations,
			},
		});

		if (result.status === "refused") {
			return toolError(
				"invalid",
				"The change set was refused. Nothing was proposed.",
				{
					problems: result.problems.map(
						(problem) =>
							`${problem.index === undefined ? "" : `#${String(problem.index)} `}${problem.message}`,
					),
				},
			);
		}

		if (input.dryRun === true) {
			return jsonResult({
				status: "valid",
				description: await describeWith(req.payload, options, {
					changeSet: result.changeSet,
					user: req.user,
				}),
			});
		}

		const sink = mcpx.onPropose ?? options.changes?.onPropose;
		let id: unknown;

		try {
			id = sink ? (await sink(result.changeSet, { req })).id : undefined;
		} catch (error) {
			req.payload.logger.error({
				err: error,
				msg: "[payloadcms-mcpx] The change set sink failed.",
			});

			// A ValidationError is about the stored task, not the agent's arguments.
			if (
				error instanceof APIError &&
				error.isPublic &&
				!(error instanceof ValidationError)
			) {
				return toToolError(error, req.payload.logger);
			}
		}

		if (typeof id !== "string" || id === "") {
			return toolError(
				"unavailable",
				"The change set could not be submitted for review. Nothing was proposed.",
			);
		}

		return jsonResult({
			status: "pendingReview",
			changeSetId: id,
			title: result.changeSet.title,
		});
	},
});
