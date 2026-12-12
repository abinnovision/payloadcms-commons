import {
	formatScopes,
	offeredScopes,
	parseScopes,
	scopeChoices,
} from "../scopes.js";

import type { McpxAuthlet } from "./authlet.js";
import type { GrantAuthorization } from "../connections/tokens.js";
import type { NormalizedOptions } from "../options.js";
import type { DecideArgs } from "authlet";
import type { Endpoint } from "payload";

const LEVELS = new Set(["read", "write", "publish"]);

/**
 * The consent form as `decide` arguments, or `null` for a form to refuse. An
 * allow must post exactly one level and only scopes in `offered` as `scope`;
 * other fields are ignored.
 */
export const parseDecision = (
	form: FormData,
	offered: readonly string[],
): DecideArgs<GrantAuthorization> | null => {
	const consent = form.get("consent");
	const allow = form.get("allow");
	const picked = form.getAll("scope");

	if (typeof consent !== "string" || consent === "") {
		return null;
	}

	if (allow === "false") {
		return { consent, allow: false };
	}

	if (
		allow !== "true" ||
		picked.filter((entry) => typeof entry === "string" && LEVELS.has(entry))
			.length !== 1 ||
		!picked.every(
			(entry) => typeof entry === "string" && offered.includes(entry),
		)
	) {
		return null;
	}

	const scopes = formatScopes(parseScopes(picked as string[], offered).scopes);

	return {
		consent,
		allow: true,
		authorization: { scopes },
		scope: scopes.split(" "),
	};
};

/**
 * `P/decide`: the consent view's native form posts here. Sets no CSP, as a
 * `form-action` would block authlet's redirect to the client.
 */
export const decideEndpoint = (
	options: NormalizedOptions,
	authlet: McpxAuthlet,
): Endpoint => {
	const offered = offeredScopes(scopeChoices(options));

	return {
		path: `${options.endpointPath}/oauth/decide`,
		method: "post",
		handler: async (req) => {
			// Payload types its request apart from the Web `Request` it is at runtime.
			const request = req as unknown as Request;
			const form = await request.formData().catch(() => null);
			const args = form && parseDecision(form, offered);

			return args
				? await authlet.decide(request, args)
				: new Response(null, { status: 400 });
		},
	};
};
