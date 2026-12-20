import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import { defineMcpxTool, isToolVisible } from "./define-tool.js";

import type { McpxAnyTool, McpxBuiltinEnv, McpxToolEnv } from "./types.js";
import type { AccessResult } from "payload";

describe("defineMcpxTool", () => {
	it("infers the handler's arguments from a fixed input schema", () => {
		const tool = defineMcpxTool({
			name: "echo",
			description: "Echoes a message.",
			access: () => true,
			inputSchema: { message: z.string(), times: z.number().optional() },
			handler: ({ args }) => {
				expectTypeOf(args).toEqualTypeOf<{
					message: string;
					times?: number | undefined;
				}>();

				return { content: [{ type: "text", text: args.message }] };
			},
		});

		expectTypeOf(tool).toEqualTypeOf<McpxAnyTool>();
		expect(tool.name).toBe("echo");
	});

	it("infers the handler's arguments from a shape built per request", () => {
		const tool = defineMcpxTool({
			name: "whichCollection",
			description: "Echoes back a collection this key may read.",
			collection: "posts",
			requires: "read",
			inputSchema: (env) => ({
				collection: z.enum(env.collections.readable as [string, ...string[]]),
				depth: z.number().optional(),
			}),
			handler: ({ args }) => {
				expectTypeOf(args).toEqualTypeOf<{
					collection: string;
					depth?: number | undefined;
				}>();

				return { content: [{ type: "text", text: args.collection }] };
			},
		});

		expectTypeOf(tool).toEqualTypeOf<McpxAnyTool>();
		expect(tool.name).toBe("whichCollection");
	});

	it("takes stated arguments where the shape erases to z.ZodRawShape", () => {
		const erased = (env: McpxToolEnv): z.ZodRawShape => ({
			collection: z.enum(env.collections.readable as [string, ...string[]]),
		});
		const tool = defineMcpxTool<z.ZodRawShape, { collection: string }>({
			name: "erased",
			description: "A tool whose shape comes from a helper.",
			collection: "posts",
			requires: "read",
			inputSchema: erased,
			handler: ({ args }) => {
				expectTypeOf(args).toEqualTypeOf<{ collection: string }>();

				return { content: [{ type: "text", text: args.collection }] };
			},
		});

		expectTypeOf(tool).toEqualTypeOf<McpxAnyTool>();
		expect(tool.name).toBe("erased");
	});
});

describe("isToolVisible", () => {
	it("shows a standalone tool only where its access returns true", async () => {
		const env = { req: {} } as unknown as McpxBuiltinEnv;
		const visible = (result: AccessResult) =>
			isToolVisible(
				defineMcpxTool({
					name: "standalone",
					description: "",
					access: () => result,
					handler: () => ({ content: [] }),
				}),
				env,
			);

		expect(await visible(true)).toBe(true);
		expect(await visible(false)).toBe(false);
		expect(await visible({ id: { equals: 1 } })).toBe(false);
	});
});
