import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import { defineMcpxTool, isToolVisible } from "./define-tool.js";

import type { McpxAnyTool, McpxToolEnv } from "./types.js";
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

		expect(tool.name).toBe("echo");
	});

	it("infers the handler's arguments from a shape built per request", () => {
		const tool = defineMcpxTool({
			name: "whichCollection",
			description: "Echoes back a collection this key may read.",
			collection: "posts",
			requires: "read",
			inputSchema: (scope) => ({
				collection: z.enum(scope.collections.readable as [string, ...string[]]),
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

		expect(tool.name).toBe("whichCollection");
	});

	it("holds tools of differing shapes in one registry", () => {
		/*
		 * The registry type every tool list uses: `options.tools`, the builtins
		 * and the registration loop. A tool with concrete arguments has to fit it
		 * or the unified route does not hold.
		 */
		const fixed = defineMcpxTool({
			name: "fixed",
			description: "A tool with a fixed shape.",
			access: () => true,
			inputSchema: { message: z.string() },
			handler: ({ args }) => ({
				content: [{ type: "text", text: args.message }],
			}),
		});

		/*
		 * A shape assembled from helpers that erase to `z.ZodRawShape` leaves
		 * nothing to infer from, so the argument type is stated instead.
		 */
		const dynamic = defineMcpxTool<{ collection: string }>({
			name: "dynamic",
			description: "A tool whose shape depends on the key.",
			collection: "posts",
			requires: "read",
			inputSchema: (scope) => ({
				collection: z.enum(scope.collections.readable as [string, ...string[]]),
			}),
			handler: ({ args }) => ({
				content: [{ type: "text", text: args.collection }],
			}),
		});

		const registry: McpxAnyTool[] = [fixed, dynamic];

		expect(registry.map((tool) => tool.name)).toEqual(["fixed", "dynamic"]);
	});
});

describe("isToolVisible", () => {
	it("shows a standalone tool only where its access returns true", async () => {
		const env = { req: {} } as unknown as McpxToolEnv;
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
