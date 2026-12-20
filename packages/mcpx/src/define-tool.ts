import { executeAccess } from "payload";
import { z } from "zod";

import type {
	McpxAnyTool,
	McpxBuiltinEnv,
	McpxTool,
	McpxToolBase,
	McpxToolHandler,
} from "./types.js";
import type { Access } from "payload";

type BuiltinTool<Shape extends z.ZodRawShape, Args> = McpxToolBase<
	Shape,
	McpxBuiltinEnv
> &
	McpxToolHandler<Args, McpxBuiltinEnv> & {
		available: (env: McpxBuiltinEnv) => boolean;
	};

/**
 * A builtin tool: visible where `available` holds for the request's env.
 */
export type McpxBuiltinTool = BuiltinTool<z.ZodRawShape, never>;

/**
 * A custom tool. The handler's arguments are inferred from `inputSchema`,
 * fixed or built per request. A shape built from helpers that erase to
 * `z.ZodRawShape` leaves nothing to infer from, so state the arguments:
 * `defineMcpxTool<z.ZodRawShape, Args>`.
 */
export function defineMcpxTool<
	Shape extends z.ZodRawShape = z.ZodRawShape,
	Args = z.infer<z.ZodObject<Shape>>,
>(tool: McpxTool<Shape, Args>): McpxAnyTool {
	return tool;
}

/**
 * A builtin tool, typed like {@link defineMcpxTool}.
 */
export function defineBuiltinTool<
	Shape extends z.ZodRawShape = z.ZodRawShape,
	Args = z.infer<z.ZodObject<Shape>>,
>(tool: BuiltinTool<Shape, Args>): McpxBuiltinTool {
	return tool;
}

/**
 * Strict, so an unknown argument is rejected by name instead of stripped.
 */
export const toolInputSchema = (
	tool: McpxAnyTool | McpxBuiltinTool,
	env: McpxBuiltinEnv,
): z.ZodObject =>
	z.strictObject(
		typeof tool.inputSchema === "function"
			? tool.inputSchema(env)
			: (tool.inputSchema ?? {}),
	);

/**
 * Whether the request sees `tool`: a builtin where it is available, a bound
 * tool where its operation is not denied on its collection, a standalone tool
 * where its `access` returns `true`.
 */
export const isToolVisible = async (
	tool: McpxAnyTool | McpxBuiltinTool,
	env: McpxBuiltinEnv,
): Promise<boolean> => {
	if ("available" in tool) {
		return tool.available(env);
	}

	const { req } = env;

	if (tool.collection === undefined) {
		return (await tool.access({ req })) === true;
	}

	const access = req.payload.collections[tool.collection]?.config.access as
		Record<string, Access | undefined> | undefined;
	const rule = access?.[tool.requires];

	if (!rule) {
		return false;
	}

	// v4's `executeAccess` requires `slug`; v3 ignores the extra key.
	const accessArgs = { disableErrors: true, req, slug: tool.collection };

	return (await executeAccess(accessArgs, rule)) !== false;
};
