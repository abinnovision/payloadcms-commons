import { invalid } from "./options.js";

import type { NormalizedOptions, StartupLogger } from "./options.js";
import type { FlueCollectionGrant } from "./types.js";
import type { mcpxExposureOf } from "@abinnovision/payloadcms-mcpx";

/** The operations a grant may tick, each with the one it requires. */
const GRANTS = ["read", "write", "publish", "delete"] as const;
const REQUIRES: Partial<
	Record<(typeof GRANTS)[number], (typeof GRANTS)[number]>
> = { write: "read", publish: "write", delete: "read" };

type Exposure = ReturnType<typeof mcpxExposureOf>;

/**
 * Refuses a grant on an entity mcpx does not expose, a publish grant where
 * the entity has no drafts and a grant without the one it requires, naming
 * the agent and the path, and an agent taking files when mcpx does not
 * expose the files collection. Warns where an
 * ambient agent may delete, as its deletes run with nobody watching.
 */
export const validateGrants = (
	exposure: Exposure,
	settings: Pick<NormalizedOptions, "agents" | "files">,
	logger: Pick<StartupLogger, "warn">,
): void => {
	const { files } = settings;
	const exposed = (namespace: "collections" | "globals", slug: string) =>
		exposure[namespace].find((entity) => entity.slug === slug);

	for (const agent of settings.agents) {
		const refuse = (path: string, reason: string): never => {
			throw invalid(`Agent "${agent.slug}": capabilities.${path} ${reason}`);
		};

		if (agent.files && files && !exposed("collections", files.collection)) {
			throw invalid(
				`Agent "${agent.slug}" takes files, but mcpx does not expose "${files.collection}". Add "${files.collection}": {} to mcpxPlugin({ collections }) so agents with files can read it.`,
			);
		}

		for (const namespace of ["collections", "globals"] as const) {
			for (const [slug, value] of Object.entries(
				agent.capabilities[namespace] ?? {},
			)) {
				const grant = value as FlueCollectionGrant;

				for (const operation of GRANTS.filter((name) => grant[name])) {
					const path = `${namespace}.${slug}.${operation}`;
					const required = REQUIRES[operation];

					const entity = exposed(namespace, slug);

					if (!entity || (operation === "publish" && !entity.drafts)) {
						refuse(
							path,
							"is not exposed by mcpx. Expose it in mcpx's options.",
						);
					}

					if (required && !grant[required]) {
						refuse(path, `needs ${namespace}.${slug}.${required} as well.`);
					}
				}
			}
		}

		for (const [name, granted] of Object.entries(
			agent.capabilities.tools ?? {},
		)) {
			if (granted && !exposure.tools.includes(name)) {
				refuse(`tools.${name}`, "is not an mcpx tool.");
			}
		}

		if (
			agent.ambient &&
			Object.values(agent.capabilities.collections ?? {}).some(
				(grant) => grant.delete,
			)
		) {
			logger.warn(
				`[payloadcms-flue] Agent "${agent.slug}" runs ambient and may delete: its deletes run unattended.`,
			);
		}
	}
};
