import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
	StreamableHTTPClientTransport,
	StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { toolError } from "../result.js";
import { MCPX_VERSION } from "../version.js";

import type {
	McpxAccess,
	McpxAnyTool,
	McpxTool,
	McpxToolContext,
} from "../types.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type {
	CallToolResult,
	Tool,
	ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import type { PayloadRequest } from "payload";

type Args = Record<string, unknown>;

type HeaderValues = Record<string, string>;

// `McpError.code` is a plain number.
const REQUEST_TIMEOUT: number = ErrorCode.RequestTimeout;
const CONNECTION_CLOSED: number = ErrorCode.ConnectionClosed;

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_CACHE_TTL_MS = 300_000;
// A failed listing is not retried sooner, so a down upstream does not slow every request.
const BACKOFF_MS = 30_000;

// Keys whose constraints taking `.shape` would silently drop.
const UNSUPPORTED_ROOT_KEYS = [
	"allOf",
	"anyOf",
	"oneOf",
	"patternProperties",
] as const;

export interface UpstreamToolRule {
	/**
	 * Default: `name` followed by the upstream tool name in PascalCase.
	 */
	name?: string;
	/**
	 * Default: the upstream's description.
	 */
	description?: string;
	/**
	 * Top-level arguments removed from the schema the client sees; set them in
	 * `call`. A tool whose upstream schema lacks one is hidden.
	 */
	omit?: string[];
	/**
	 * Returns the arguments to send. Refuse by throwing a public Payload
	 * `APIError`.
	 */
	call?: (args: Args, ctx: McpxToolContext<Args>) => Args | Promise<Args>;
}

export interface McpxUpstreamConfig {
	/**
	 * camelCase prefix of the tool names, and the label in errors and logs.
	 */
	name: string;
	url: string | URL;
	/**
	 * The tools appear, and the upstream is contacted, only where this returns
	 * `true` for the request; a `Where` counts as denied.
	 */
	access: McpxAccess;
	/**
	 * The credentials for `req.user`, built on every call. Client request
	 * headers are never forwarded.
	 */
	headers: (req: PayloadRequest) => HeaderValues | Promise<HeaderValues>;
	/**
	 * The upstream tools to expose, keyed by their upstream name.
	 */
	tools: Record<string, true | UpstreamToolRule>;
	/**
	 * Runs before the tool's own `call`.
	 */
	call?: UpstreamToolRule["call"];
	/**
	 * Deadline for the whole call: connect, the tool call and closing. Also
	 * bounds listing the tools. Default 30 000.
	 */
	timeoutMs?: number;
	/**
	 * How long a tool listing is reused. Default 300 000.
	 */
	cacheTtlMs?: number;
}

/**
 * Runs `use` on a fresh client whose every request, the closing one included,
 * is aborted at `deadline`. Closing never throws.
 */
const withClient = async <T>(
	args: { url: string | URL; headers: HeaderValues; deadline: AbortSignal },
	use: (client: Client) => Promise<T>,
): Promise<T> => {
	const { deadline } = args;
	const client = new Client({ name: "payloadcms-mcpx", version: MCPX_VERSION });
	const transport = new StreamableHTTPClientTransport(new URL(args.url), {
		requestInit: { headers: args.headers },
		fetch: (url, init) =>
			fetch(url, {
				...init,
				signal: init?.signal
					? AbortSignal.any([init.signal, deadline])
					: deadline,
			}),
	});

	try {
		// The SDK's own transport type misses exactOptionalPropertyTypes.
		await client.connect(transport as Transport);

		return await use(client);
	} finally {
		// Cleanup failures must never replace the call's result or error.
		await transport.terminateSession().catch(() => undefined);
		await client.close().catch(() => undefined);
	}
};

const toZod = (schema: unknown): z.ZodType | undefined => {
	try {
		return z.fromJSONSchema(schema as never);
	} catch {
		// An unconvertible schema hides the tool.
		return undefined;
	}
};

const listTools = (
	url: string | URL,
	headers: HeaderValues,
	timeoutMs: number,
): Promise<Tool[]> =>
	withClient(
		{ url, headers, deadline: AbortSignal.timeout(timeoutMs) },
		async (client) => {
			const tools: Tool[] = [];
			let cursor: string | undefined;

			do {
				// eslint-disable-next-line no-await-in-loop
				const page = await client.listTools(
					cursor === undefined ? {} : { cursor },
				);

				tools.push(...page.tools);
				cursor = page.nextCursor;
			} while (cursor !== undefined);

			return tools;
		},
	);

const pascalCase = (name: string): string =>
	name
		.split(/[-_.]/)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join("");

/**
 * The shape a listed tool is exposed with, or why it cannot be.
 */
const shapeOf = (
	tool: Tool | undefined,
	omit: Set<string>,
):
	| { problem: string; omitted?: true }
	| { tool: Tool; shape: z.ZodRawShape } => {
	if (!tool) {
		return { problem: "is not offered by the upstream" };
	}

	const schema = toZod(tool.inputSchema);

	// A schema-valued `additionalProperties` would be lost to strict wrapping.
	if (
		!(schema instanceof z.ZodObject) ||
		typeof tool.inputSchema["additionalProperties"] === "object" ||
		UNSUPPORTED_ROOT_KEYS.some((key) => key in tool.inputSchema)
	) {
		return { problem: "has an input schema that is not a plain object" };
	}

	const missing = [...omit].find((key) => !Object.hasOwn(schema.shape, key));

	if (missing !== undefined) {
		return { problem: `has no argument "${missing}" to omit`, omitted: true };
	}

	return {
		tool,
		shape: Object.fromEntries(
			Object.entries(schema.shape).filter(([key]) => !omit.has(key)),
		),
	};
};

interface CachedTool {
	description: string;
	annotations: ToolAnnotations | undefined;
	shape: z.ZodRawShape;
}

/**
 * mcpx tools that forward to the allowlisted tools of one upstream MCP server,
 * acting as the caller through `headers`. Their schemas are listed from the
 * upstream and cached; a tool the upstream does not offer as expected is
 * hidden.
 */
export const mcpxUpstream = (config: McpxUpstreamConfig): McpxAnyTool[] => {
	const label = `[payloadcms-mcpx] Upstream "${config.name}"`;

	// Checked at runtime too, for configs written without types.

	if (typeof config.access !== "function") {
		throw new Error(
			`${label} needs access, e.g. access: ({ req }) => hasScope(req, "${config.name}").`,
		);
	}

	const allows = async (req: PayloadRequest): Promise<boolean> =>
		(await config.access({ req })) === true;
	const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const ttlMs = config.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
	const allowlist = Object.entries(config.tools).map(
		([upstreamName, entry]) => {
			const rule = entry === true ? {} : entry;

			if (rule.omit?.length && !config.call && !rule.call) {
				throw new Error(
					`${label}: tool "${upstreamName}" omits arguments, but no \`call\` sets them.`,
				);
			}

			return {
				upstreamName,
				rule,
				name: rule.name ?? `${config.name}${pascalCase(upstreamName)}`,
				omit: new Set(rule.omit),
			};
		},
	);

	let cache = new Map<string, CachedTool>();
	let fetchedAt: number | undefined;
	let failedAt: number | undefined;
	let inflight: Promise<void> | undefined;

	// Never rejects, so a refresh left running in the background is safe.
	const refresh = async (req: PayloadRequest): Promise<void> => {
		const { logger } = req.payload;
		let headers: HeaderValues;

		try {
			headers = await config.headers(req);
		} catch (error) {
			// One user without credentials must not start the backoff for everyone.
			logger.debug({
				err: error,
				msg: `${label}: no headers for this request, so the tools were not listed.`,
			});

			return;
		}

		try {
			const listed = new Map(
				(await listTools(config.url, headers, timeoutMs)).map((tool) => [
					tool.name,
					tool,
				]),
			);
			const next = new Map<string, CachedTool>();

			for (const { upstreamName, rule, omit } of allowlist) {
				const result = shapeOf(listed.get(upstreamName), omit);

				if ("problem" in result) {
					// An omit key that is gone means its guard cannot apply.
					logger["omitted" in result ? "error" : "warn"](
						`${label}: tool "${upstreamName}" ${result.problem}, so it is hidden.`,
					);
					continue;
				}

				next.set(upstreamName, {
					description: rule.description ?? result.tool.description ?? "",
					annotations: result.tool.annotations,
					shape: result.shape,
				});
			}

			cache = next;
			fetchedAt = Date.now();
		} catch (error) {
			// A key the upstream refuses is the triggering user's, not an outage.
			if (
				error instanceof StreamableHTTPError &&
				(error.code === 401 || error.code === 403)
			) {
				logger.debug({
					err: error,
					msg: `${label}: the upstream refused this request's credentials, so the tools were not listed.`,
				});

				return;
			}

			// Stale entries stay; the upstream is retried after the backoff.
			failedAt = Date.now();
			logger.error({ err: error, msg: `${label}: listing tools failed.` });
		}
	};

	const prepare: McpxAnyTool["prepare"] = async (scope) => {
		const now = Date.now();

		if (!(await allows(scope.req))) {
			return;
		}

		if (
			(fetchedAt !== undefined && now - fetchedAt < ttlMs) ||
			(failedAt !== undefined && now - failedAt < BACKOFF_MS)
		) {
			return;
		}

		inflight ??= refresh(scope.req).finally(() => {
			inflight = undefined;
		});

		// An expired cache is still served while it refreshes in the background.
		if (fetchedAt === undefined) {
			await inflight;
		}
	};

	return allowlist.map(({ upstreamName, rule, name }) => {
		const upstreamTool: McpxTool<z.ZodRawShape, Args> = {
			name,
			description: () => cache.get(upstreamName)?.description ?? "",
			annotations: () => cache.get(upstreamName)?.annotations,
			inputSchema: () => cache.get(upstreamName)?.shape ?? {},
			access: async ({ req }) => cache.has(upstreamName) && (await allows(req)),
			prepare,
			handler: async (ctx) => {
				const first = config.call ? await config.call(ctx.args, ctx) : ctx.args;
				const args = rule.call ? await rule.call(first, ctx) : first;

				const headers = await config.headers(ctx.req);
				const deadline = AbortSignal.timeout(timeoutMs);

				try {
					// `timeout` keeps the SDK's own 60 s request default from cutting in first.
					return (await withClient(
						{ url: config.url, headers, deadline },
						(client) =>
							client.callTool(
								{ name: upstreamName, arguments: args },
								undefined,
								{ timeout: timeoutMs },
							),
					)) as CallToolResult;
				} catch (error) {
					if (
						deadline.aborted ||
						(error instanceof McpError && error.code === REQUEST_TIMEOUT)
					) {
						return toolError(
							"unavailable",
							`Upstream "${config.name}" timed out.`,
						);
					}

					// A JSON-RPC error the upstream answered with, such as invalid params.
					if (error instanceof McpError && error.code !== CONNECTION_CLOSED) {
						return toolError("invalid", error.message);
					}

					// Native `Headers` refuses CR and LF here, before anything is sent.
					ctx.req.payload.logger.error({ err: error, msg: `${label} failed.` });

					return toolError(
						"unavailable",
						`Upstream "${config.name}" is unavailable.`,
					);
				}
			},
		};

		return upstreamTool;
	});
};
