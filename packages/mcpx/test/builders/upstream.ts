import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
	CallToolRequestSchema,
	ErrorCode,
	ListToolsRequestSchema,
	McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { createServer } from "node:http";

import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { AddressInfo } from "node:net";

/**
 * The tools of the "notes" upstream, with the raw JSON Schemas a non-zod
 * server publishes: no root `additionalProperties` on `find_notes`, a free-form
 * nested object on `save_note`.
 */
export const NOTES_TOOLS: Tool[] = [
	{
		name: "find_notes",
		description: "Finds notes.",
		inputSchema: {
			type: "object",
			properties: { query: { type: "string" }, owner: { type: "string" } },
			required: ["query"],
		},
		annotations: { readOnlyHint: true },
	},
	{
		name: "save_note",
		description: "Saves a note.",
		inputSchema: {
			type: "object",
			properties: {
				text: { type: "string" },
				meta: { type: "object", additionalProperties: true },
			},
			required: ["text"],
			additionalProperties: false,
		},
	},
	{
		name: "notes.list-all",
		description: "Lists every note.",
		inputSchema: { type: "object" },
	},
];

export interface UpstreamCall {
	name: string;
	args: Record<string, unknown>;
	headers: Headers;
}

export interface NotesUpstream {
	url: string;
	calls: UpstreamCall[];
	/**
	 * What `tools/list` answers with; replace to change the upstream.
	 */
	tools: Tool[];
	/**
	 * Answer every request with 503.
	 */
	down: boolean;
	/**
	 * How many sessions were started, refused ones included. Listing the tools
	 * starts one.
	 */
	connects: number;
	close: () => void;
}

/**
 * A stateless MCP server on a local port. It answers 401 to the key "revoked". `find_notes` with the query "fail"
 * answers with an error result, with "invalid" with a JSON-RPC error, with
 * "slow" after `slowMs`.
 */
export const serveNotesUpstream = async (): Promise<NotesUpstream> => {
	const upstream: NotesUpstream = {
		url: "",
		calls: [],
		tools: NOTES_TOOLS,
		down: false,
		connects: 0,
		close: () => undefined,
	};

	const http = createServer((incoming, outgoing) => {
		void (async () => {
			if (incoming.method !== "POST") {
				outgoing.writeHead(405).end();

				return;
			}

			const chunks: Buffer[] = [];

			for await (const chunk of incoming) {
				chunks.push(chunk as Buffer);
			}

			const body = Buffer.concat(chunks);

			if (body.toString().includes('"initialize"')) {
				upstream.connects += 1;
			}

			if (incoming.headers.authorization === "Bearer revoked") {
				outgoing.writeHead(401).end();

				return;
			}

			if (upstream.down) {
				outgoing.writeHead(503).end();

				return;
			}

			const headers = new Headers();

			for (const [key, value] of Object.entries(incoming.headers)) {
				if (typeof value === "string") {
					headers.set(key, value);
				}
			}

			const mcp = new McpServer(
				{ name: "notes", version: "0" },
				{ capabilities: { tools: {} } },
			);

			mcp.server.setRequestHandler(ListToolsRequestSchema, () => ({
				tools: upstream.tools,
			}));
			mcp.server.setRequestHandler(
				CallToolRequestSchema,
				async ({ params }) => {
					const args = params.arguments ?? {};

					upstream.calls.push({ name: params.name, args, headers });

					if (args["query"] === "invalid") {
						throw new McpError(ErrorCode.InvalidParams, "Invalid query.");
					}

					if (args["query"] === "slow") {
						await new Promise((done) => {
							setTimeout(done, 500);
						});
					}

					return {
						content: [{ type: "text", text: JSON.stringify({ args }) }],
						...(args["query"] === "fail" ? { isError: true } : {}),
					};
				},
			);

			const transport = new WebStandardStreamableHTTPServerTransport({
				enableJsonResponse: true,
			});

			await mcp.connect(transport);

			const response = await transport.handleRequest(
				new Request(`http://localhost${incoming.url ?? "/"}`, {
					method: "POST",
					headers,
					body,
				}),
			);

			outgoing.writeHead(
				response.status,
				Object.fromEntries(response.headers.entries()),
			);
			outgoing.end(Buffer.from(await response.arrayBuffer()));
			await mcp.close();
		})();
	});

	await new Promise<void>((listening) => {
		http.listen(0, "127.0.0.1", listening);
	});

	const { port } = http.address() as AddressInfo;

	upstream.url = `http://127.0.0.1:${String(port)}/mcp`;
	upstream.close = () => {
		http.closeAllConnections();
		http.close();
	};

	return upstream;
};
