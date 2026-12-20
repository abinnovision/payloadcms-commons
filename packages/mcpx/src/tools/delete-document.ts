import { Forbidden } from "payload";

import { readDraft, resolveCollection, staleReadResult } from "./document.js";
import {
	expectedUpdatedAtShape,
	idSchema,
	slugsFor,
	slugEnum,
} from "./shared.js";
import { allowsDocument } from "../access.js";
import { defineBuiltinTool } from "../define-tool.js";
import { jsonResult, toolError } from "../result.js";
import { withTrashIntent } from "../write/publish-intent.js";
import { withTransaction } from "../write/transaction.js";

import type { CollectionRef } from "../entity.js";
import type { McpxBuiltinEnv } from "../types.js";
import type { PayloadRequest } from "payload";

const REFUSALS = `Refused when the document is unknown, already in trash, changed since "expectedUpdatedAt" or not deletable by the user.`;

// Names the collections whose deletes cannot be undone.
const permanenceSentence = (env: McpxBuiltinEnv): string => {
	const permanent = slugsFor(env, "delete").collections.filter(
		(slug) => env.req.payload.collections[slug]?.config.trash !== true,
	);

	if (permanent.length === 0) {
		return " Documents move to trash.";
	}

	const sentence = ` Deletes in ${permanent.join(", ")} are permanent.`;

	return permanent.length === slugsFor(env, "delete").collections.length
		? sentence
		: `${sentence} Other documents move to trash.`;
};

/*
 * A delete is held to `access.delete`, a trash move to `access.update` as
 * well, with the marked `data` the trash move sends.
 */
const mayDelete = async (
	req: PayloadRequest,
	target: CollectionRef,
	deletedAt: string,
): Promise<boolean> =>
	(await allowsDocument(req, target, "delete")) &&
	(!target.config.trash ||
		(await allowsDocument(
			req,
			target,
			"update",
			withTrashIntent({ deletedAt }),
		)));

/**
 * Deletes one collection document, or moves it to trash where the collection
 * enables it. Available where the config exposes `delete` and the request is
 * granted it.
 */
export const deleteDocument = defineBuiltinTool({
	name: "deleteDocument",
	description: (env) =>
		`Deletes one document. ${REFUSALS}${permanenceSentence(env)}`,
	annotations: { destructiveHint: true, openWorldHint: false },
	available: (env) => env.collections.deletable.length > 0,
	inputSchema: (env) => ({
		collection: slugEnum(env.collections.deletable),
		id: idSchema,
		...expectedUpdatedAtShape,
	}),
	handler: async ({ args, env }) => {
		const target: CollectionRef = {
			...resolveCollection(env, args.collection, "delete"),
			id: args.id,
		};
		const { req } = env;
		const { payload } = req;
		// Typed as required, but unset unless the collection enables it.
		const trash = (target.config.trash as boolean | undefined) ?? false;

		return await withTransaction(req, async () => {
			const doc = await readDraft(env, {
				target,
				locale: undefined,
				trash: true,
			});

			if (doc["deletedAt"]) {
				return toolError(
					"conflict",
					"The document is already in the trash. Emptying the trash is not available.",
				);
			}

			const stale = staleReadResult(
				doc,
				args.expectedUpdatedAt,
				"The document changed since you read it. Read it again before deleting.",
			);

			if (stale) {
				return stale;
			}

			const deletedAt = new Date().toISOString();

			if (!(await mayDelete(req, target, deletedAt))) {
				throw new Forbidden(req.t);
			}

			if (trash) {
				await payload.update({
					collection: target.slug,
					id: target.id,
					data: withTrashIntent({ deletedAt }),
					depth: 0,
					overrideAccess: false,
					overrideLock: false,
					req,
				});
			} else {
				await payload.delete({
					collection: target.slug,
					id: target.id,
					depth: 0,
					overrideAccess: false,
					overrideLock: false,
					req,
				});
			}

			return jsonResult({
				collection: target.slug,
				id: target.id,
				movedToTrash: trash,
			});
		});
	},
});
