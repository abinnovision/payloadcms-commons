import type { McpxAuthlet } from "./authlet.js";
import type { NormalizedOptions } from "../options.js";
import type { Endpoint, PayloadHandler } from "payload";

type Method = "get" | "options" | "post";

/*
 * The authlet paths below the issuer, which is `endpointPath + "/oauth"`.
 * authlet serves its RFC 8414 metadata only at the site root, so the
 * issuer-relative `oauth-authorization-server` path is not registered.
 */
const ROUTES: [string, Method[]][] = [
	["/authorize", ["get"]],
	["/token", ["post", "options"]],
	["/register", ["post", "options"]],
	["/revoke", ["post", "options"]],
	["/jwks", ["get", "options"]],
	["/.well-known/openid-configuration", ["get", "options"]],
	["/.well-known/oauth-protected-resource", ["get", "options"]],
];

/**
 * The OAuth endpoints, each forwarding the request to `authlet`. Payload's
 * request is the Web `Request` on both majors.
 */
export const oauthEndpoints = (
	options: NormalizedOptions,
	authlet: McpxAuthlet,
): Endpoint[] => {
	// Payload types its request apart from the Web `Request` it is at runtime.
	const handler: PayloadHandler = async (req) =>
		(await authlet.handle(req as unknown as Request)) ??
		new Response(null, { status: 404 });

	return ROUTES.flatMap(([path, methods]) =>
		methods.map((method) => ({
			path: `${options.endpointPath}/oauth${path}`,
			method,
			handler,
		})),
	);
};
