import { APIError } from "payload";

import type { McpxActionMeta } from "../../src/index.js";
import type { CollectionConfig, GlobalConfig } from "payload";

/*
 * Annotated endpoints for the action specs. Not part of the default fixture
 * config: a spec passes `gadgets` and `bulletin` to `bootPayload`.
 */

/**
 * How often the `echo` handler ran, so a spec can tell a refused call never
 * reached it.
 */
export const echoCalls = { count: 0 };

const WRITE_MODES = ["draft", "publish", "bulkUpdate", "bulkDelete"];

/**
 * A drafts collection whose `hidden` documents nobody can read, with a
 * relation to populate and a title that fails after the write, so a rollback
 * can be observed.
 */
export const gadgets: CollectionConfig = {
	slug: "gadgets",
	versions: { drafts: true },
	access: { read: () => ({ hidden: { not_equals: true } }) },
	hooks: {
		afterChange: [
			({ doc }) => {
				if (doc.title === "Explode") {
					throw new Error("Exploded after the write.");
				}
			},
		],
	},
	fields: [
		{ name: "title", type: "text" },
		{ name: "hidden", type: "checkbox" },
		{ name: "tag", type: "relationship", relationTo: "tags" },
	],
	endpoints: [
		{
			path: "/:id/echo",
			method: "post",
			handler: async (req) => {
				echoCalls.count += 1;

				return Response.json({
					userId: req.user?.id,
					principal: req.context["mcpx"]
						? (req.context["mcpx"] as { principal?: string }).principal
						: undefined,
					mcpx: Boolean(req.context["mcpx"]),
					locale: req.locale,
					data: await req.json?.(),
					routeParams: req.routeParams,
				});
			},
			custom: {
				mcpx: {
					name: "echo",
					description: "Echoes what the handler sees.",
					fields: [
						{ name: "note", type: "text", required: true },
						{ name: "size", type: "select", options: ["small", "large"] },
					],
				} satisfies McpxActionMeta,
			},
		},
		{
			path: "/:id/retitle",
			method: "post",
			handler: async (req) => {
				const id = req.routeParams?.["id"] as string;
				const doc = await req.payload.findByID({
					collection: "gadgets" as never,
					id,
					depth: 1,
					draft: true,
					req,
				});
				const tag = (doc as unknown as { tag?: { name?: string } }).tag;
				const updated = await req.payload.update({
					collection: "gadgets" as never,
					id,
					data: { title: `Tagged ${tag?.name ?? "none"}` },
					req,
				});

				return Response.json({
					title: (updated as unknown as { title: string }).title,
				});
			},
			custom: {
				mcpx: {
					name: "retitle",
					description: "Titles the document after its populated tag.",
				} satisfies McpxActionMeta,
			},
		},
		{
			path: "/:id/write",
			method: "post",
			handler: async (req) => {
				const id = req.routeParams?.["id"] as string;
				const { mode } = req.data as { mode: string };
				const collection = "gadgets" as never;
				const data = { title: `Written by ${mode}` };

				if (mode === "draft") {
					await req.payload.update({ collection, id, data, req });
				} else if (mode === "publish") {
					await req.payload.update({
						collection,
						id,
						data: { title: "Published", _status: "published" },
						draft: false,
						req,
					});
				} else if (mode === "bulkUpdate") {
					await req.payload.update({
						collection,
						where: { id: { equals: id } },
						data,
						req,
					});
				} else {
					await req.payload.delete({
						collection,
						where: { id: { equals: id } },
						req,
					});
				}

				return Response.json({ mode });
			},
			custom: {
				mcpx: {
					name: "write",
					description: "Writes the document the way mode says.",
					fields: [
						{
							name: "mode",
							type: "select",
							required: true,
							options: WRITE_MODES,
						},
					],
				} satisfies McpxActionMeta,
			},
		},
		{
			path: "/teapot",
			method: "post",
			handler: () => {
				throw new APIError("I am a teapot.", 418, undefined, true);
			},
			custom: {
				mcpx: {
					name: "teapot",
					description: "Throws a public error.",
				} satisfies McpxActionMeta,
			},
		},
		{
			path: "/crash",
			method: "post",
			handler: () => {
				throw new Error("Internal detail.");
			},
			custom: {
				mcpx: {
					name: "crash",
					description: "Throws a plain error.",
				} satisfies McpxActionMeta,
			},
		},
		{
			path: "/stream",
			method: "post",
			handler: () =>
				new Response("data: hello\n\n", {
					headers: { "content-type": "text/event-stream" },
				}),
			custom: {
				mcpx: {
					name: "stream",
					description: "Answers with server-sent events.",
				} satisfies McpxActionMeta,
			},
		},
		{
			path: "/plain",
			method: "post",
			handler: () => new Response("hello"),
			custom: {
				mcpx: {
					name: "plain",
					description: "Answers with plain text.",
				} satisfies McpxActionMeta,
			},
		},
		{
			path: "/form",
			method: "post",
			handler: async (req) => {
				const form = await req.formData?.();

				return Response.json({ keys: [...(form?.keys() ?? [])] });
			},
			custom: {
				mcpx: {
					name: "form",
					description: "Reads the body as form data.",
				} satisfies McpxActionMeta,
			},
		},
	],
};

/**
 * The user the `search` action's access refuses.
 */
export const NO_ACTIONS_EMAIL = "no-actions@actions.test";

/**
 * A global without versions whose action writes it, and whose `search` action
 * reads.
 */
export const bulletin: GlobalConfig = {
	slug: "bulletin",
	versions: false,
	fields: [{ name: "message", type: "text" }],
	endpoints: [
		{
			path: "/post",
			method: "post",
			handler: async (req) => {
				const { message } = req.data as { message: string };
				const doc = await req.payload.updateGlobal({
					slug: "bulletin" as never,
					data: { message },
					req,
				});

				return Response.json({
					message: (doc as unknown as { message: string }).message,
				});
			},
			custom: {
				mcpx: {
					name: "post",
					description: "Writes the bulletin message.",
					fields: [{ name: "message", type: "text", required: true }],
				} satisfies McpxActionMeta,
			},
		},
		{
			path: "/search",
			method: "get",
			handler: (req) =>
				Response.json({
					query: req.query,
					term: req.searchParams.get("term"),
				}),
			custom: {
				mcpx: {
					name: "search",
					description: "Echoes the query.",
					requires: "read",
					access: ({ req }) => req.user?.["email"] !== NO_ACTIONS_EMAIL,
					fields: [
						{ name: "term", type: "text" },
						{ name: "limit", type: "number" },
					],
				} satisfies McpxActionMeta,
			},
		},
	],
};
