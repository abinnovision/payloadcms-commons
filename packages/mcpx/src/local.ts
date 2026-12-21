import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { parseAllow, relationId } from "./auth/resolve.js";
import { actAs } from "./endpoint/handler.js";
import { createMcpServer, prepareTools } from "./endpoint/server.js";
import { optionsOf } from "./plugin.js";
import { createLocalRequest } from "./request.js";
import { knownScopes, parseScopes } from "./scopes.js";
import { MCPX_VERSION } from "./version.js";

import type { McpxOnPropose } from "./changes/protocol.js";
import type { McpxScope } from "./scopes.js";
import type { McpxAllow, McpxUser } from "./types.js";
import type { Payload } from "payload";

/**
 * An MCP client connected in process to the tools of the plugin installed on
 * `payload`, acting as `user` with `scopes`, capped by the plugin config.
 * Implied scopes are added and names the server does not know are dropped;
 * without a known scope it throws. The caller vouches for `user`: no
 * connection is checked, and Payload's access control runs as that user.
 * Without a connection there is nothing to upload against, so uploads are
 * unavailable. `allow` limits the client to the exposed slugs it lists; every
 * other slug is denied, in both namespaces. With `changes` on, a client
 * holding `propose` hands its change sets to `onPropose` instead of the
 * plugin's sink, each stamped with `context` as `origin.context`. `close` also
 * closes the server.
 */
export const createMcpxClient = async (
	payload: Payload,
	args: {
		user: McpxUser;
		scopes: readonly McpxScope[];
		allow?: McpxAllow;
		onPropose?: McpxOnPropose;
		context?: Readonly<Record<string, string>>;
	},
): Promise<Client> => {
	const options = optionsOf(payload);
	const { user } = args;

	if (
		relationId(user) === undefined ||
		user.collection !== options.userCollection
	) {
		throw new Error(
			`[payloadcms-mcpx] createMcpxClient needs a user of the "${options.userCollection}" collection with an id.`,
		);
	}

	const allow = args.allow && parseAllow(args.allow, options);

	if (allow === null) {
		throw new Error(
			"[payloadcms-mcpx] createMcpxClient got an allow that lists a slug this server does not expose.",
		);
	}

	const { scopes } = parseScopes(args.scopes, knownScopes(options));

	if (scopes.size === 0) {
		throw new Error(
			"[payloadcms-mcpx] createMcpxClient got no scope this server knows.",
		);
	}

	const req = await createLocalRequest(payload, user);
	const scope = await actAs(req, options, user, {
		scopes,
		...(allow && { allow }),
		...(args.onPropose && { onPropose: args.onPropose }),
		...(args.context && { context: { ...args.context } }),
	});
	const localScope = { ...scope, uploads: false };

	await prepareTools(localScope, options);

	const server = await createMcpServer(localScope, options);
	const client = new Client({ name: "mcpx-local", version: MCPX_VERSION });
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();

	await server.connect(serverTransport);
	await client.connect(clientTransport);

	return client;
};
