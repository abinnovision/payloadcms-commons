import { presetCapabilities } from "../capabilities.js";

import type { McpxAuthlet } from "./authlet.js";
import type { GrantAuthorization } from "../connections/tokens.js";
import type { NormalizedOptions } from "../options.js";
import type { DecideArgs } from "authlet";
import type { Endpoint } from "payload";

/**
 * The consent form as `decide` arguments, or `null` for a form to refuse. An
 * allow must name a preset the config defines; other fields are ignored.
 */
export const parseDecision = (
	options: NormalizedOptions,
	form: FormData,
): DecideArgs<GrantAuthorization> | null => {
	const consent = form.get("consent");
	const allow = form.get("allow");
	const preset = form.get("access");

	if (typeof consent !== "string" || consent === "") {
		return null;
	}

	if (allow === "false") {
		return { consent, allow: false };
	}

	if (allow !== "true" || presetCapabilities(options, preset) === undefined) {
		return null;
	}

	return {
		consent,
		allow: true,
		authorization: { preset: preset as string },
	};
};

/**
 * `P/decide`: the consent view's native form posts here. Sets no CSP, as a
 * `form-action` would block authlet's redirect to the client.
 */
export const decideEndpoint = (
	options: NormalizedOptions,
	authlet: McpxAuthlet,
): Endpoint => ({
	path: `${options.endpointPath}/oauth/decide`,
	method: "post",
	handler: async (req) => {
		// Payload types its request apart from the Web `Request` it is at runtime.
		const request = req as unknown as Request;
		const form = await request.formData().catch(() => null);
		const args = form && parseDecision(options, form);

		return args
			? await authlet.decide(request, args)
			: new Response(null, { status: 400 });
	},
});
