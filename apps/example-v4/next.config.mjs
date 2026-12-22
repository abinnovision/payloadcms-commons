import { withPayload } from "@payloadcms/next/withPayload";

/*
 * The plugins are workspace symlinks, so their own `payload`,
 * `@payloadcms/ui` and `@payloadcms/richtext-lexical` imports resolve from
 * `packages/<name>/` to the v3 copy hoisted to the repository root. These aliases resolve them from this app,
 * which has v4 installed in its own node_modules. The `payload` CLI scripts
 * and the tsconfig solve the same problem with `preserveSymlinks`.
 */
/** @type {import('next').NextConfig} */
const nextConfig = {
	/*
	 * Bundled by Turbopack, the Hatchet SDK cannot open the worker's listener
	 * ("Cannot find module as expression is too dynamic"), so the worker in
	 * `src/instrumentation.ts` never receives a run. Node loads it instead.
	 */
	serverExternalPackages: ["@hatchet-dev/typescript-sdk"],
	turbopack: {
		resolveAlias: {
			payload: "payload",
			"payload/*": "payload/*",
			"@payloadcms/ui": "@payloadcms/ui",
			"@payloadcms/ui/*": "@payloadcms/ui/*",
			"@payloadcms/richtext-lexical": "@payloadcms/richtext-lexical",
			"@payloadcms/richtext-lexical/*": "@payloadcms/richtext-lexical/*",
		},
	},
};

export default withPayload(nextConfig);
