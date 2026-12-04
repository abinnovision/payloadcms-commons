import { InvalidConfiguration } from "payload";

import type { Config, SanitizedConfig } from "payload";

/**
 * The admin user collection by Payload's own rule: `admin.user`, else the
 * first auth collection. mcpx connections, its strategy and OAuth consent act
 * as this collection. Throws where neither exists: Payload adds its default
 * `users` collection only after plugins ran.
 */
export const mcpxUserCollection = (
	config: Config | SanitizedConfig,
): string => {
	const slug =
		config.admin?.user ??
		config.collections?.find((collection) => Boolean(collection.auth))?.slug;

	if (slug === undefined) {
		throw new InvalidConfiguration(
			"[payloadcms-mcpx] mcpx needs an auth collection; add one or set admin.user.",
		);
	}

	return slug;
};
