import { z } from "zod";

import type { McpxAnyTool, McpxTool, McpxToolEnv } from "./types.js";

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
 * Strict, so an unknown argument is rejected by name instead of stripped.
 */
export const toolInputSchema = (
	tool: McpxAnyTool,
	env: McpxToolEnv,
): z.ZodObject =>
	z.strictObject(
		typeof tool.inputSchema === "function"
			? tool.inputSchema(env)
			: (tool.inputSchema ?? {}),
	);

/**
 * A tool that does not decide for itself is gated by its own grant in the preset.
 */
export const isToolEnabled = (tool: McpxAnyTool, env: McpxToolEnv): boolean =>
	tool.isEnabled
		? tool.isEnabled(env)
		: env.capabilities.tools[tool.name] === true;
