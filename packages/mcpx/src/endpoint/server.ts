import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { toToolError } from "./errors.js";
import { isToolVisible, toolInputSchema } from "../define-tool.js";
import { BUILTIN_TOOLS } from "../tools/builtin.js";
import { liveWriteSlugs } from "../tools/shared.js";
import { fileSlugs } from "../upload/file.js";
import { MCPX_REPOSITORY_URL } from "../version.js";

import type { McpxBuiltinTool } from "../define-tool.js";
import type { NormalizedOptions } from "../options.js";
import type { McpxAnyTool, McpxToolExtra, McpxBuiltinEnv } from "../types.js";
import type {
	CallToolResult,
	ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import type { PayloadRequest } from "payload";

// May be built from the env, to name the entities this connection writes live.
const toolDescription = (
	tool: McpxAnyTool | McpxBuiltinTool,
	env: McpxBuiltinEnv,
): string =>
	typeof tool.description === "function"
		? tool.description(env)
		: tool.description;

// Like the description, may be built from the env.
const toolAnnotations = (
	tool: McpxAnyTool | McpxBuiltinTool,
	env: McpxBuiltinEnv,
): ToolAnnotations | undefined =>
	typeof tool.annotations === "function"
		? tool.annotations(env)
		: tool.annotations;

/**
 * Awaits each distinct `prepare` of the configured tools. A failure is logged
 * and skipped, so one broken tool cannot take the endpoint down.
 */
export const prepareTools = async (
	env: McpxBuiltinEnv,
	options: NormalizedOptions,
): Promise<void> => {
	const prepares = new Set(options.tools.map((tool) => tool.prepare));

	await Promise.all(
		[...prepares].map(async (prepare) => {
			try {
				await prepare?.(env);
			} catch (error) {
				env.req.payload.logger.error({
					err: error,
					msg: "[payloadcms-mcpx] Tool prepare failed.",
				});
			}
		}),
	);
};

/**
 * The `extra` of a call that runs outside an MCP session, such as an upload
 * or an applied change set: there is nothing to notify.
 */
export const NO_SESSION = {
	signal: new AbortController().signal,
	requestId: "local",
	sendNotification: () => Promise.resolve(),
	sendRequest: () => Promise.reject(new Error("No MCP session.")),
} as unknown as McpxToolExtra;

/**
 * Runs one tool call. Payload's public errors become error results; anything
 * else is logged and reported as an internal error.
 */
export const runTool = async (
	tool: McpxAnyTool | McpxBuiltinTool,
	args: unknown,
	env: McpxBuiltinEnv,
	req: PayloadRequest,
	extra: McpxToolExtra,
): Promise<CallToolResult> => {
	try {
		const ctx = { args: args as never, env, req, extra };
		// Fails 2.x handlers that still read `scope`; stays out of spreads and JSON.
		Object.defineProperty(ctx, "scope", {
			get() {
				throw new Error(
					"[payloadcms-mcpx] The handler argument scope was renamed to env.",
				);
			},
			enumerable: false,
		});

		return await tool.handler(ctx);
	} catch (error) {
		return toToolError(error, req.payload.logger);
	}
};

const WRITE_STEP = {
	tools: ["patchDocument", "createDocument", "duplicateDocument"],
	does: "the write",
};

/* The call order across tools. A step keeps only the tools this connection has. */
const WORKFLOW: { tools: string[]; does: string }[] = [
	{ tools: ["listCapabilities"], does: "what this connection may access" },
	{ tools: ["describeSchema"], does: "the fields" },
	{
		tools: ["findDocuments", "getDocument"],
		does: 'the content and its "updatedAt"',
	},
	WRITE_STEP,
	{ tools: ["validateDocument"], does: "what blocks publishing" },
	{ tools: ["publishDocument"], does: "make the draft public" },
	{
		tools: ["runAction"],
		does: 'an action listCapabilities lists; describeSchema with "action" gives its args',
	},
];

const UPLOAD_STEP =
	'A write that returns "upload": PUT the file bytes to its "url" with its "headers". The response is the result of the write.';

const PATHS = `describeSchema takes and returns schema paths. Every other "path", and "from" in a patch operation, is a pointer into a document, with a 0-based index where a schema path has "*" for an array element or a block slug: "/layout/sections/sectionWrapper/identifier" is "/layout/sections/0/identifier". In rich text a pointer enters the rich text state: "/content/block/callout/tone" is "/content/root/children/3/fields/tone". getDocument "outline" gives the index.`;

const DRAFTS =
	"Writes are saved as drafts, except in collections and globals without drafts, which patchDocument names: those go live immediately.";

const DRAFTS_ONLY = "Every write is saved as a draft.";

/**
 * The workflow for the tools this connection has, and what its writes reach.
 */
const serverInstructions = (env: McpxBuiltinEnv): string => {
	const enabled = new Set(
		BUILTIN_TOOLS.filter((tool) => tool.available(env)).map(
			(tool) => tool.name,
		),
	);
	const { creatable, writable } = env.collections;
	const uploads = fileSlugs(env, [...creatable, ...writable]).length > 0;
	const steps = WORKFLOW.flatMap((step) => {
		const present = step.tools.filter((name) => enabled.has(name));

		if (present.length === 0) {
			return [];
		}

		const line = `${present.join(" or ")}: ${step.does}.`;

		return step === WRITE_STEP && uploads ? [line, UPLOAD_STEP] : [line];
	}).map((step, index) => `${String(index + 1)}. ${step}`);
	const publishing = enabled.has("publishDocument")
		? ""
		: " This connection cannot publish. A person publishes drafts in the admin panel.";
	const drafts =
		liveWriteSlugs(env, "write").length === 0 ? DRAFTS_ONLY : DRAFTS;
	const writes = enabled.has("patchDocument")
		? `\n\n${drafts}${publishing}`
		: "";
	// Schema paths exist only where describeSchema does.
	const paths = enabled.has("describeSchema") ? `\n\n${PATHS}` : "";

	return `Call the tools in this order:\n${steps.join("\n")}${paths}${writes}`;
};

/**
 * One server per request. Builtin and configured tools take the same route,
 * each registered against the connection's scopes, so `tools/list` shows exactly
 * what the connection may call. The tool handlers of one JSON-RPC batch run one at a time,
 * so a failed call cannot roll back a write another call reported as done.
 */
export const createMcpServer = async (
	env: McpxBuiltinEnv,
	options: NormalizedOptions,
): Promise<McpServer> => {
	const { req } = env;
	let queue: Promise<unknown> = Promise.resolve();

	const server = new McpServer(
		{
			name: options.serverInfo.name,
			version: options.serverInfo.version,
			...(options.diagnostics ? { websiteUrl: MCPX_REPOSITORY_URL } : {}),
		},
		{
			instructions: serverInstructions(env),
		},
	);

	for (const tool of [...BUILTIN_TOOLS, ...options.tools]) {
		// eslint-disable-next-line no-await-in-loop
		if (!(await isToolVisible(tool, env))) {
			continue;
		}

		const annotations = toolAnnotations(tool, env);

		server.registerTool(
			tool.name,
			{
				description: toolDescription(tool, env),
				inputSchema: toolInputSchema(tool, env),
				...(annotations ? { annotations } : {}),
			},
			(args, extra): Promise<CallToolResult> => {
				const result = queue.then(
					async (): Promise<CallToolResult> =>
						await runTool(tool, args, env, req, extra),
				);

				queue = result.catch(() => undefined);

				return result;
			},
		);
	}

	return server;
};
