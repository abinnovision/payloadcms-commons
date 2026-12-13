import { executeAccess } from "payload";
import { z } from "zod";

import type {
	McpxAnyTool,
	McpxTool,
	McpxToolBase,
	McpxToolEnv,
	McpxToolHandler,
} from "./types.js";
import type { Access } from "payload";

type BuiltinTool<Shape extends z.ZodRawShape, Args> = McpxToolBase<Shape> &
	McpxToolHandler<Args> & {
		available: (env: McpxToolEnv) => boolean;
	};

/**
 * A builtin tool: visible where `available` holds for the request's env.
 */
export type McpxBuiltinTool = BuiltinTool<z.ZodRawShape, never>;

/**
 * Fixed shape; arguments inferred from it.
 */
export function defineMcpxTool<Shape extends z.ZodRawShape>(
	tool: McpxTool<Shape> & {
		inputSchema?: Shape;
	},
): McpxTool<Shape>;
/**
 * Per-request shape returned as an object literal; arguments inferred from it.
 */
export function defineMcpxTool<Shape extends z.ZodRawShape>(
	tool: McpxTool<Shape> & {
		inputSchema: (env: McpxToolEnv) => Shape;
	},
): McpxAnyTool;
/**
 * Per-request shape built from helpers that erase to `z.ZodRawShape`, as the
 * builtins do. Nothing to infer from, so state the arguments instead.
 */
export function defineMcpxTool<Args>(
	tool: McpxTool<z.ZodRawShape, Args> & {
		inputSchema: (env: McpxToolEnv) => z.ZodRawShape;
	},
): McpxAnyTool;
export function defineMcpxTool(tool: McpxAnyTool): McpxAnyTool {
	return tool;
}

/**
 * A builtin tool whose per-request shape is an object literal; arguments
 * inferred from it.
 */
export function defineBuiltinTool<Shape extends z.ZodRawShape>(
	tool: BuiltinTool<Shape, z.infer<z.ZodObject<Shape>>> & {
		inputSchema: (env: McpxToolEnv) => Shape;
	},
): McpxBuiltinTool;
/**
 * A builtin tool whose shape erases to `z.ZodRawShape`; arguments stated.
 */
export function defineBuiltinTool<Args>(
	tool: BuiltinTool<z.ZodRawShape, Args> & {
		inputSchema: (env: McpxToolEnv) => z.ZodRawShape;
	},
): McpxBuiltinTool;
export function defineBuiltinTool(
	tool: BuiltinTool<z.ZodRawShape, never>,
): McpxBuiltinTool {
	return tool;
}

/**
 * Strict, so an unknown argument is rejected by name instead of stripped.
 */
export const toolInputSchema = (
	tool: McpxAnyTool | McpxBuiltinTool,
	env: McpxToolEnv,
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
	env: McpxToolEnv,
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
