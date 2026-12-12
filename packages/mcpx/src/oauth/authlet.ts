import { createAuthlet } from "authlet";
import crypto from "node:crypto";
import { executeAuthStrategies } from "payload";

import { createClientMetadataFetch } from "./safe-fetch.js";
import { isOwnerUser } from "../connections/collection.js";
import { grantTokenHooks } from "../connections/tokens.js";
import { offeredScopes, parseScopes, scopeChoices } from "../scopes.js";

import type {
	GrantAuthorization,
	GrantUser,
	PayloadHolder,
} from "../connections/tokens.js";
import type { NormalizedOptions } from "../options.js";
import type { Authlet } from "authlet";
import type { Config } from "payload";

/**
 * The authlet instance serving mcpx's OAuth endpoints.
 */
export type McpxAuthlet = Authlet<GrantAuthorization, GrantUser>;

const resourceOf = (config: Config, options: NormalizedOptions): string =>
	`${String(config.serverURL)}${config.routes?.api ?? "/api"}${options.endpointPath}`;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// `config.secret` is the raw string at plugin time on both majors.
const deriveSecret = (secret: string): string =>
	Buffer.from(
		crypto.hkdfSync("sha256", secret, "", "mcpx-authlet", 32),
	).toString("base64url");

/**
 * Builds the authlet instance for `config`. Throws for a `serverURL` authlet
 * does not accept as canonical and for an `oauth.secret` under 32 characters.
 * The browser user and the token hooks need `holder`, filled in `onInit`.
 */
export const createMcpxAuthlet = (
	config: Config,
	options: NormalizedOptions,
	holder: PayloadHolder,
): McpxAuthlet => {
	// `"/"` mounts the admin at the root, whose pages then start with a single slash.
	const admin = (config.routes?.admin ?? "/admin").replace(/\/$/, "");

	return createAuthlet<GrantAuthorization, GrantUser>({
		resource: resourceOf(config, options),
		secret: options.oauth?.secret ?? deriveSecret(config.secret),
		consentPage: `${admin}/mcp/authorize`,
		loginUrl: (returnTo) =>
			`${admin}/login?redirect=${encodeURIComponent(returnTo)}`,
		/*
		 * The admin session only: a user of another auth collection, one a
		 * strategy attached MCP auth to, or a Payload API key is signed out
		 * here, so a client credential cannot consent to OAuth.
		 */
		getUser: async (req) => {
			const { payload } = holder;

			if (!payload) {
				return null;
			}

			const headers = new Headers(req.headers);

			headers.set("DisableAutologin", "true");

			const { user } = await executeAuthStrategies({ headers, payload });

			if (!user || !isOwnerUser(user, options.userCollection)) {
				return null;
			}

			return { id: String(user.id), payloadId: user.id };
		},
		fetchClientMetadata: createClientMetadataFetch({
			hosts: options.oauth?.clientMetadataHosts,
		}),
		tokens: grantTokenHooks(options, holder),
		scopes: offeredScopes(scopeChoices(options)),
	});
};

/**
 * The consent view's `loadConsent`: the pending authorization behind
 * `consent` as plain data, or `null` where it is invalid, expired or not the
 * signed-in admin user's.
 */
export const createConsentLoader = (
	config: Config,
	options: NormalizedOptions,
	authlet: McpxAuthlet,
) => {
	const issuer = `${resourceOf(config, options)}/oauth`;
	const choices = scopeChoices(options);
	const offered = offeredScopes(choices);

	// `readConsent` reads only the headers; the page request's URL is not a real one.
	return async (headers: Headers, consent: string) => {
		const found = await authlet.readConsent(
			new Request(issuer, { headers }),
			consent,
		);

		if (!found) {
			return null;
		}

		const { client } = found;
		const redirect = new URL(client.redirectUri);
		// What the client asked for, at least Read.
		const scopes = parseScopes(found.scope, offered).scopes.add("read");

		return {
			clientName: client.name,
			...(client.kind === "metadata" ? { metadataHost: client.host } : {}),
			redirectHost: redirect.host,
			loopback: LOOPBACK_HOSTS.has(redirect.hostname),
			choices,
			scopes: [...scopes],
		};
	};
};
