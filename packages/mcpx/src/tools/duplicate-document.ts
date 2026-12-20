import { Forbidden } from "payload";

import { resolveCollection, writtenResult } from "./document.js";
import {
	idSchema,
	liveWriteSentence,
	localeOf,
	stringEnum,
	slugsFor,
} from "./shared.js";
import { defineBuiltinTool } from "../define-tool.js";
import { withDuplicateIntent } from "../write/publish-intent.js";

import type { DocumentId } from "../entity.js";
import type { McpxBuiltinEnv } from "../types.js";

/*
 * Upload collections are left out because Payload copies the file by fetching
 * it, which bypasses the upload grant.
 */
const duplicableSlugs = (env: McpxBuiltinEnv): string[] =>
	slugsFor(env, "create").collections.filter(
		(slug) =>
			env.req.payload.collections[slug]?.config.disableDuplicate !== true &&
			!env.exposure.collections.some(
				(entity) => entity.slug === slug && entity.isUpload,
			),
	);

const DESCRIPTION = (env: McpxBuiltinEnv): string =>
	`Copies a document into a new one in the same collection. Use it instead of getDocument and createDocument to copy a document. It copies the latest version, the draft if there is one, in every locale. Unique text fields get " - Copy" appended. Returns the same fields as createDocument. To rename the copy, call patchDocument with the returned "updatedAt".

${liveWriteSentence(env, "create")}`;

/**
 * Wraps Payload's duplicate, which checks read access on the source and create
 * access on the copy, and runs the fields' `beforeDuplicate` hooks.
 */
export const duplicateDocument = defineBuiltinTool({
	name: "duplicateDocument",
	description: DESCRIPTION,
	annotations: {
		readOnlyHint: false,
		destructiveHint: false,
		idempotentHint: false,
		openWorldHint: false,
	},
	available: (env) => duplicableSlugs(env).length > 0,
	inputSchema: (env) => ({
		collection: stringEnum(duplicableSlugs(env)),
		id: idSchema,
	}),
	handler: async ({ args, env }) => {
		const target = resolveCollection(env, args.collection, "create");

		if (!duplicableSlugs(env).includes(target.slug)) {
			throw new Forbidden(env.req.t);
		}

		const created = (await env.req.payload.duplicate({
			collection: target.slug,
			id: args.id,
			// Lets the draft guard keep the source id, which it strips otherwise.
			data: withDuplicateIntent({}),
			depth: 0,
			draft: true,
			overrideAccess: false,
			req: env.req,
		})) as Record<string, unknown>;

		return await writtenResult(env, {
			target: { ...target, id: created["id"] as DocumentId },
			locale: localeOf(env, undefined),
		});
	},
});
