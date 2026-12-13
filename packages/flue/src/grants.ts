import { invalid } from "./options.js";

import type { NormalizedOptions, StartupLogger } from "./options.js";
import type { mcpxExposureOf } from "@abinnovision/payloadcms-mcpx";

// Each built-in mcpx scope grants `read`; app scopes grant none.
const READING_SCOPES = new Set(["read", "write", "publish", "delete"]);

type Exposure = ReturnType<typeof mcpxExposureOf>;

/**
 * Refuses an agent without scopes, with a scope mcpx does not know or with an
 * allowlisted slug mcpx does not expose, naming the agent, and an agent taking
 * files when mcpx does not expose the files collection or no scope of the
 * agent grants `read`. Warns where an ambient agent may delete, as its
 * deletes run with nobody watching.
 */
export const validateGrants = (
	exposure: Exposure,
	settings: Pick<NormalizedOptions, "agents" | "files">,
	logger: Pick<StartupLogger, "warn">,
): void => {
	const { files } = settings;

	for (const agent of settings.agents) {
		const refuse = (reason: string): never => {
			throw invalid(`Agent "${agent.slug}" ${reason}`);
		};

		if (agent.files && files) {
			if (!exposure.collections.some(({ slug }) => slug === files.collection)) {
				refuse(
					`takes files, but mcpx does not expose "${files.collection}". Add "${files.collection}": { access: { update: false } } to mcpxPlugin({ collections }) so agents with files can read it.`,
				);
			}

			if (!agent.scopes.some((scope) => READING_SCOPES.has(scope))) {
				refuse('takes files, so its scopes need "read".');
			}
		}

		if (agent.scopes.length === 0) {
			refuse('needs at least one scope, such as scopes: ["read"].');
		}

		for (const scope of agent.scopes) {
			if (!exposure.scopes.includes(scope)) {
				refuse(`has the scope "${scope}", which mcpx does not know.`);
			}
		}

		for (const namespace of ["collections", "globals"] as const) {
			for (const slug of agent.allow?.[namespace] ?? []) {
				if (!exposure[namespace].some((entity) => entity.slug === slug)) {
					refuse(
						`allows ${namespace} "${slug}", which mcpx does not expose. Expose it in mcpx's options.`,
					);
				}
			}
		}

		if (agent.ambient && agent.scopes.includes("delete")) {
			logger.warn(
				`[payloadcms-flue] Agent "${agent.slug}" runs ambient and may delete: its deletes run unattended.`,
			);
		}
	}
};
