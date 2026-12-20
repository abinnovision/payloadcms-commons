import { InvalidConfiguration } from "payload";

import type { Config } from "payload";

/**
 * The key mcpx stamps its settings under on the config it returns. In the
 * global symbol registry, so every loaded copy of mcpx reads the same key.
 */
export const SETTINGS = Symbol.for("@abinnovision/payloadcms-mcpx/settings");

/**
 * What a plugin that builds on mcpx needs to know about it.
 */
export interface McpxSettings {
	/**
	 * The admin user collection mcpx acts as.
	 */
	userCollection: string;
	/**
	 * The endpoint path below the API route.
	 */
	endpointPath: string;
	/**
	 * `endpointPath` below the API route, as a client requests it.
	 */
	mcpPath: string;
}

/**
 * The settings of the mcpx plugin that built `config`, for plugins that run
 * after it while the config is built. Throws where mcpx has not run on the
 * config.
 */
export const mcpxSettingsOf = (
	config: Pick<Config, "routes">,
): McpxSettings => {
	const settings = (config as Record<symbol, unknown>)[SETTINGS] as
		Omit<McpxSettings, "mcpPath"> | undefined;

	if (settings === undefined) {
		throw new InvalidConfiguration(
			"[payloadcms-mcpx] mcpxSettingsOf found no mcpx settings on the config. Install mcpxPlugin before this plugin.",
		);
	}

	return {
		userCollection: settings.userCollection,
		endpointPath: settings.endpointPath,
		mcpPath: `${config.routes?.api ?? "/api"}${settings.endpointPath}`,
	};
};
