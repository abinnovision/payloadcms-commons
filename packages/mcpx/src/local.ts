import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { relationId } from "./auth/resolve.js";
import { actAs } from "./endpoint/handler.js";
import { createMcpServer, prepareTools } from "./endpoint/server.js";
import { optionsOf } from "./plugin.js";
import { createLocalRequest } from "./request.js";
import { knownScopes, parseScopes } from "./scopes.js";
import { MCPX_VERSION } from "./version.js";

import type { McpxScope } from "./scopes.js";
import type { McpxUser } from "./types.js";
import type { Payload } from "payload";

/**
 * An MCP client connected in process to the tools of the plugin installed on
 * `payload`, acting as `user` with `scopes`, capped by the plugin config.
 * Implied scopes are added and names the server does not know are dropped. The caller vouches for
 * `user`: no connection is checked, and Payload's access control runs as that
 * user. Without a connection there is nothing to upload against, so uploads
 * are unavailable. `close` also closes the server.
 */
export const createMcpxClient = async (
	payload: Payload,
	args: { user: McpxUser; scopes: readonly McpxScope[] },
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

	const req = await createLocalRequest(payload, user);
	const scope = await actAs(req, options, user, {
		scopes: parseScopes(args.scopes, knownScopes(options)).scopes,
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
