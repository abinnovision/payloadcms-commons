import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { relationId } from "./auth/resolve.js";
import { resolveCapabilities, storedCapabilities } from "./capabilities.js";
import { actAs } from "./endpoint/handler.js";
import { createMcpServer, prepareTools } from "./endpoint/server.js";
import { optionsOf } from "./plugin.js";
import { createLocalRequest } from "./request.js";
import { MCPX_VERSION } from "./version.js";

import type {
	McpxCapabilities,
	McpxCapabilityGrant,
	McpxUser,
} from "./types.js";
import type { Payload } from "payload";

/**
 * What one entity grants, keyed by operation.
 */
export type McpxLocalEntityCapabilities = McpxCapabilityGrant;

/**
 * What an in-process client may do. The plugin config caps it the same way it
 * caps a connection.
 */
export type McpxLocalCapabilities = McpxCapabilities;

/**
 * An MCP client connected in process to the tools of the plugin installed on
 * `payload`, acting as `user` with `capabilities`. The caller vouches for
 * `user`: no connection is checked, and Payload's access control runs as that
 * user. Without a connection there is nothing to upload against, so uploads
 * are unavailable. `close` also closes the server.
 */
export const createMcpxClient = async (
	payload: Payload,
	args: { user: McpxUser; capabilities: McpxLocalCapabilities },
): Promise<Client> => {
	const options = optionsOf(payload);
	const { user, capabilities } = args;

	if (
		relationId(user) === undefined ||
		user.collection !== options.userCollection
	) {
		throw new Error(
			`[payloadcms-mcpx] createMcpxClient needs a user of the "${options.userCollection}" collection with an id.`,
		);
	}

	const req = await createLocalRequest(payload, user);
	const scope = actAs(req, options, user, {
		capabilities: resolveCapabilities(
			options,
			storedCapabilities(options, capabilities),
		),
	});
	const localScope = { ...scope, uploads: false };

	await prepareTools(localScope, options);

	const server = createMcpServer(localScope, options);
	const client = new Client({ name: "mcpx-local", version: MCPX_VERSION });
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();

	await server.connect(serverTransport);
	await client.connect(clientTransport);

	return client;
};
