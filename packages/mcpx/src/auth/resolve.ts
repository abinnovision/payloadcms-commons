import { executeAuthStrategies } from "payload";

import { CONNECTION_PRINCIPAL } from "../connections/collection.js";
import { isPlainObject, propOf } from "../guards.js";
import { knownScopes, parseScopes } from "../scopes.js";
import { isStrategyPrincipal, strategyAuthOf } from "../strategy.js";

import type { DocumentId } from "../entity.js";
import type { NormalizedOptions } from "../options.js";
import type { McpxAllow, McpxAuthResult, McpxUser } from "../types.js";
import type { Payload, PayloadRequest } from "payload";

const BEARER = /^Bearer\s+(\S+)\s*$/i;

// An adapter may hand back a Date where the bundled ones give a string.
export const toTime = (value: unknown): number =>
	typeof value === "string" || value instanceof Date
		? new Date(value).getTime()
		: Number.NaN;

const isId = (value: unknown): value is DocumentId =>
	typeof value === "string" || typeof value === "number";

/**
 * The id of a relationship value, populated or not.
 */
export const relationId = (value: unknown): DocumentId | undefined => {
	if (isId(value)) {
		return value;
	}

	return isPlainObject(value) && isId(value["id"]) ? value["id"] : undefined;
};

export const parseBearer = (headers: Headers): null | string => {
	const header = headers.get("authorization");

	if (!header) {
		return null;
	}

	return BEARER.exec(header.trim())?.[1] ?? null;
};

/**
 * Whether a resolved auth may become `req.user`: a user of the admin user
 * collection with an id, and a principal in the strategy format.
 */
export const isValidAuthResult = (
	auth: unknown,
	options: Pick<NormalizedOptions, "userCollection">,
): auth is McpxAuthResult =>
	isPlainObject(auth) &&
	isPlainObject(auth["user"]) &&
	isId(auth["user"]["id"]) &&
	auth["user"]["collection"] === options.userCollection &&
	isStrategyPrincipal(auth["principal"]);

/**
 * A copy of `allow`, or `null` when it is malformed or lists a slug mcpx
 * does not expose.
 */
export const parseAllow = (
	allow: unknown,
	options: Pick<NormalizedOptions, "collections" | "globals">,
): McpxAllow | null => {
	if (
		!isPlainObject(allow) ||
		Object.keys(allow).some((key) => key !== "collections" && key !== "globals")
	) {
		return null;
	}

	const parsed: McpxAllow = {};

	for (const key of ["collections", "globals"] as const) {
		const list = allow[key];

		if (list === undefined) {
			continue;
		}

		if (
			!Array.isArray(list) ||
			!list.every((slug) => options[key].some((entity) => entity.slug === slug))
		) {
			return null;
		}

		parsed[key] = [...(list as string[])];
	}

	return parsed;
};

/**
 * Runs Payload's auth strategies for `req` again with admin autologin
 * disabled and makes their user `req.user`. Payload resolved `req.user`
 * before the endpoint ran, and with `admin.autoLogin` that is the autologin
 * user for a request without credentials. The fresh `Headers` is marked, so
 * mcpx's own strategy answers this run and no other.
 */
export const authenticateRequest = async (
	req: PayloadRequest,
	options: Pick<NormalizedOptions, "marked">,
): Promise<void> => {
	const headers = new Headers(req.headers);

	headers.set("DisableAutologin", "true");
	options.marked.add(headers);

	const { user } = await executeAuthStrategies({
		headers,
		payload: req.payload,
		req,
	});

	req.user = user;
};

/**
 * The auth a Payload auth strategy attached to `req.user` with
 * `withMcpxAuth`, or `null`. A cookie or JWT user carries none. Malformed
 * attached auth, or an `allow` listing a slug mcpx does not expose, is
 * logged and yields `null`.
 */
export const resolveStrategyAuth = (
	req: PayloadRequest,
	options: NormalizedOptions,
): McpxAuthResult | null => {
	const { user } = req;
	const attached: unknown = strategyAuthOf(user);

	if (!user || attached === undefined) {
		return null;
	}

	const principal = propOf(attached, "principal");
	const granted = propOf(attached, "scopes");
	const { scopes } = parseScopes(
		Array.isArray(granted)
			? granted.filter((entry) => typeof entry === "string")
			: [],
		knownScopes(options),
	);

	if (
		typeof principal !== "string" ||
		principal.startsWith(CONNECTION_PRINCIPAL) ||
		scopes.size === 0 ||
		!isValidAuthResult({ user, principal, scopes }, options)
	) {
		req.payload.logger.error(
			'[payloadcms-mcpx] A Payload auth strategy attached invalid MCP auth: it needs a user of the admin user collection with an id, a principal like "source:id" not starting with "connection:" and scopes naming at least one scope this server knows.',
		);

		return null;
	}

	const allow = propOf(attached, "allow");

	if (allow === undefined) {
		return { user, principal, scopes };
	}

	const parsed = parseAllow(allow, options);

	if (!parsed) {
		req.payload.logger.error(
			`[payloadcms-mcpx] A Payload auth strategy attached MCP auth for "${principal}" whose allow lists a slug this server does not expose.`,
		);

		return null;
	}

	return { user, principal, scopes, allow: parsed };
};

/**
 * The user `userId` of the user collection when it exists, is verified and is
 * not locked out, otherwise `null`.
 */
export const checkUser = async (
	payload: Payload,
	options: NormalizedOptions,
	userId: DocumentId,
): Promise<McpxUser | null> => {
	const userCollection = payload.collections[options.userCollection];
	const lookup = {
		collection: options.userCollection,
		id: userId,
		overrideAccess: true,
		disableErrors: true,
	} as const;
	const [user, lock] = await Promise.all([
		payload.findByID({
			...lookup,
			depth: userCollection?.config.auth.depth ?? 0,
		}),
		/*
		 * `lockUntil` is hidden, so it is read on its own: showing hidden fields
		 * on the user itself would hand its hash, salt and tokens to every tool.
		 */
		payload.findByID({
			...lookup,
			depth: 0,
			showHiddenFields: true,
			select: { lockUntil: true },
		}),
	]);

	const lockUntil = toTime(lock?.["lockUntil"]);

	if (!user || user["_verified"] === false || lockUntil > Date.now()) {
		return null;
	}

	return { ...user, collection: options.userCollection };
};
