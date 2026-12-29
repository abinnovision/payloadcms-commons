import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { getAccessResults } from "payload";

import { jsonRpcError } from "./errors.js";
import { leasesAvailable, readCapped } from "./http.js";
import { createMcpServer, prepareTools } from "./server.js";
import { ensureAccessWrapped } from "../access.js";
import { authenticateRequest, resolveStrategyAuth } from "../auth/resolve.js";
import { resolveApiKeyConnection } from "../connections/api-key.js";
import { connectionAuthOf } from "../connections/strategy.js";
import { ownValue, propOf } from "../guards.js";
import { configSharp } from "../upload/image.js";

import type { McpxAuthlet } from "../oauth/authlet.js";
import type { NormalizedOptions } from "../options.js";
import type {
	McpxAuthResult,
	McpxEntityCapabilities,
	McpxExposedEntity,
	McpxRequestContext,
	McpxBuiltinEnv,
	McpxToolSlugs,
} from "../types.js";
import type { PayloadHandler, PayloadRequest } from "payload";

const BODY_BYTES_LIMIT = 4 * 1024 * 1024;

const BATCH_MESSAGES_LIMIT = 10;

type Operation = keyof McpxEntityCapabilities;

// Prerequisites first: each operation also needs the one it requires.
const OPERATIONS: { id: Operation; requires?: Operation }[] = [
	{ id: "read" },
	{ id: "write", requires: "read" },
	{ id: "publish", requires: "write" },
	{ id: "delete", requires: "read" },
];

// The Payload operation each one needs: writes and publishes update a document.
const PERMISSION_OF = {
	read: "read",
	write: "update",
	publish: "update",
	delete: "delete",
} as const satisfies Record<Operation, string>;

/**
 * Payload's access results, typed loosely: its types omit the constrained
 * form `{ permission: true, where }`.
 */
export interface McpxPermissions {
	collections?: Record<string, object>;
	globals?: Record<string, object>;
}

// A query constraint counts as permitted, since execution still applies it.
const isPermitted = (permission: unknown): boolean =>
	permission === true || propOf(permission, "permission") === true;

/**
 * The slugs a request may read, create in, write, publish and delete: an operation the
 * config does not deny on the entity, the scope of the same name, and, where
 * `permissions` is given, Payload's access for the MCP request, which mcpx
 * wraps with both, must all allow it. Creating takes the `write` scope.
 */
const slugsOf = (
	entities: McpxExposedEntity[],
	scopes: ReadonlySet<string>,
	permissions: Record<string, object> | undefined,
	checked: boolean,
): McpxToolSlugs => {
	const slugs: McpxToolSlugs = {
		readable: [],
		creatable: [],
		writable: [],
		publishable: [],
		deletable: [],
	};
	const listOf = {
		read: slugs.readable,
		write: slugs.writable,
		publish: slugs.publishable,
		delete: slugs.deletable,
	};

	for (const entity of entities) {
		const permitted = ownValue(permissions, entity.slug);
		const granted = new Set<Operation>();

		for (const { id, requires } of OPERATIONS) {
			if (
				entity[id] &&
				scopes.has(id) &&
				(requires === undefined || granted.has(requires)) &&
				(!checked || isPermitted(propOf(permitted, PERMISSION_OF[id])))
			) {
				granted.add(id);
				listOf[id].push(entity.slug);
			}
		}

		if (
			entity.access.create !== false &&
			scopes.has("write") &&
			granted.has("read") &&
			(!checked || isPermitted(propOf(permitted, "create")))
		) {
			slugs.creatable.push(entity.slug);
		}
	}

	return slugs;
};

/**
 * The env the tools of one request see: the slugs its scopes reach, capped by
 * the config and by `permissions` where given, and the locales and limits of
 * the config.
 */
export const buildScope = (
	req: PayloadRequest,
	options: NormalizedOptions,
	scopes: ReadonlySet<string>,
	permissions?: McpxPermissions,
): McpxBuiltinEnv => {
	const { localization } = req.payload.config;
	const checked = permissions !== undefined;

	return {
		req,
		collections: slugsOf(
			options.collections,
			scopes,
			permissions?.collections,
			checked,
		),
		globals: slugsOf(options.globals, scopes, permissions?.globals, checked),
		localization: localization
			? {
					locales: localization.localeCodes,
					defaultLocale: localization.defaultLocale,
				}
			: null,
		limits: options.limits,
		uploads: leasesAvailable(req) !== undefined,
		diagnostics: options.diagnostics ? options.serverInfo : null,
		sharp: options.sharp ?? configSharp(req),
		exposure: {
			collections: options.collections,
			globals: options.globals,
			actions: options.actions,
			tools: options.tools,
		},
	};
};

/**
 * The `slugs` whose config publish rule allows the request. Payload's access
 * results never run that rule. It runs without `id` or `data`, so a `Where`
 * counts as allowed, as for the other operations.
 */
const publishableOf = async (
	req: PayloadRequest,
	entities: McpxExposedEntity[],
	slugs: string[],
): Promise<string[]> => {
	const allowed = await Promise.all(
		slugs.map(async (slug) => {
			const rule = entities.find((entity) => entity.slug === slug)?.access
				.publish;
			// v4's `Access` takes `slug`; v3 ignores the extra key.
			const accessArgs = { req, data: {}, slug };

			if (typeof rule !== "function") {
				return true;
			}

			// A throwing rule denies this slug only, as `executeAccess` does at publish time.
			try {
				return Boolean(await rule(accessArgs));
			} catch (error) {
				req.payload.logger.error({
					err: error,
					msg: `[payloadcms-mcpx] The publish rule of "${slug}" threw while listing tools.`,
				});

				return false;
			}
		}),
	);

	return slugs.filter((_, index) => allowed[index]);
};

/**
 * Makes `req` act as `user`: wraps the access of the exposed entities where
 * this config is not yet wrapped, sets `req.user`, replacing any user Payload
 * resolved from cookies, and stamps `req.context.mcpx`. Returns the env the
 * tools see, read from Payload's access results for the stamped request, with
 * the actions whose `access` returns `true`.
 */
export const actAs = async (
	req: PayloadRequest,
	options: NormalizedOptions,
	user: McpxAuthResult["user"],
	mcpx: McpxRequestContext,
): Promise<McpxBuiltinEnv> => {
	ensureAccessWrapped(req.payload, options);
	req.user = user;
	req.context = { ...req.context, mcpx };

	const env = buildScope(
		req,
		options,
		mcpx.scopes,
		await getAccessResults({ req }),
	);
	const actions = await Promise.all(
		options.actions.map(async ({ access, slug }) => {
			// v4's `Access` takes `slug`; v3 ignores the extra key.
			const accessArgs = { req, slug };

			return access === undefined || (await access(accessArgs)) === true;
		}),
	);

	return {
		...env,
		collections: {
			...env.collections,
			publishable: await publishableOf(
				req,
				options.collections,
				env.collections.publishable,
			),
		},
		globals: {
			...env.globals,
			publishable: await publishableOf(
				req,
				options.globals,
				env.globals.publishable,
			),
		},
		exposure: {
			...env.exposure,
			actions: options.actions.filter((_, index) => actions[index]),
		},
	};
};

/**
 * Makes `req` act as the authenticated user, with the scopes its connection
 * or strategy resolves to, bound to its principal.
 */
export const authenticateAs = (
	req: PayloadRequest,
	options: NormalizedOptions,
	auth: McpxAuthResult,
): Promise<McpxBuiltinEnv> =>
	actAs(req, options, auth.user, {
		principal: auth.principal,
		scopes: auth.scopes,
		...(auth.allow && { allow: auth.allow }),
	});

/**
 * Who an MCP request acts as, once the strategies ran on marked headers: a
 * connection mcpx's strategy attached (OAuth), auth a host strategy attached
 * with `withMcpxAuth`, or a Payload API key of the admin user collection
 * through its connection. A user from cookies or a JWT alone is none.
 */
export const resolveRequestAuth = async (
	req: PayloadRequest,
	options: NormalizedOptions,
): Promise<McpxAuthResult | null> => {
	const { user } = req;

	if (!user) {
		return null;
	}

	const auth = connectionAuthOf(user) ?? resolveStrategyAuth(req, options);

	if (auth) {
		return auth;
	}

	return user["_strategy"] === "api-key" &&
		user.collection === options.userCollection
		? await resolveApiKeyConnection(req.payload, options, user.id)
		: null;
};

/**
 * Answers GET and DELETE on the endpoint path. The server is stateless and
 * never streams, so only POST carries meaning.
 */
export const methodNotAllowed: PayloadHandler = () =>
	jsonRpcError({
		status: 405,
		code: -32000,
		message: "Method not allowed. MCP requests must use POST.",
		headers: { allow: "POST" },
	});

/**
 * The MCP endpoint. Authenticates the request, sets `req.user` and the
 * request marker, then serves the JSON-RPC body with a fresh server and
 * transport. The auth strategies run again without admin autologin; see
 * {@link resolveRequestAuth}. With `authlet`, the 401 carries its challenge,
 * which points OAuth clients at the resource metadata.
 */
export const createMcpxHandler =
	(options: NormalizedOptions, authlet?: McpxAuthlet): PayloadHandler =>
	async (req) => {
		await authenticateRequest(req, options);

		const auth = await resolveRequestAuth(req, options);

		if (!auth) {
			return jsonRpcError({
				status: 401,
				code: -32001,
				message: authlet
					? "Unauthorized: a valid Payload API key or OAuth access token is required."
					: "Unauthorized: a valid Payload API key is required.",
				headers: {
					"www-authenticate":
						authlet
							?.challenge(req as unknown as Request)
							.headers.get("www-authenticate") ?? "Bearer",
				},
			});
		}

		const env = await authenticateAs(req, options, auth);

		let parsedBody: unknown;
		try {
			const body = await readCapped(req, BODY_BYTES_LIMIT);

			if (body === null) {
				return jsonRpcError({
					status: 413,
					code: -32000,
					message: `Request body too large: the limit is ${String(BODY_BYTES_LIMIT / 1024 / 1024)} MB.`,
				});
			}

			parsedBody =
				body === undefined
					? undefined
					: JSON.parse(new TextDecoder().decode(body));
		} catch {
			return jsonRpcError({
				status: 400,
				code: -32700,
				message: "Parse error: Invalid JSON",
			});
		}

		if (parsedBody === undefined || req.url === undefined) {
			return jsonRpcError({
				status: 400,
				code: -32600,
				message: "Invalid request: a JSON body is required.",
			});
		}

		if (Array.isArray(parsedBody) && parsedBody.length > BATCH_MESSAGES_LIMIT) {
			return jsonRpcError({
				status: 400,
				code: -32600,
				message: `Invalid request: a batch may hold at most ${String(BATCH_MESSAGES_LIMIT)} messages.`,
			});
		}

		await prepareTools(env, options);

		const server = await createMcpServer(env, options);

		// No session id generator means stateless: one transport per request.
		const transport = new WebStandardStreamableHTTPServerTransport({
			enableJsonResponse: true,
		});

		await server.connect(transport);

		/*
		 * The transport insists on both media types in Accept; every answer is
		 * JSON anyway, so the header is normalized rather than enforced.
		 */
		const headers = new Headers(req.headers);

		headers.set("accept", "application/json, text/event-stream");

		try {
			return await transport.handleRequest(
				new Request(req.url, { method: "POST", headers }),
				{ parsedBody },
			);
		} finally {
			await server.close();
		}
	};
