import { combineQueries, executeAccess, Forbidden } from "payload";

import { readDraft, resolveCollection, staleReadResult } from "./document.js";
import {
	expectedUpdatedAtShape,
	idSchema,
	slugsFor,
	stringEnum,
} from "./shared.js";
import { defineMcpxTool } from "../define-tool.js";
import { errorResult, jsonResult } from "../result.js";
import { withTrashIntent } from "../write/publish-intent.js";
import { withTransaction } from "../write/transaction.js";

import type { CollectionRef } from "../entity.js";
import type { McpxToolScope } from "../types.js";
import type { PayloadRequest, Where } from "payload";

const REFUSALS = `Refused when the document is unknown, already in trash, changed since "expectedUpdatedAt" or not deletable by the user.`;

// Names the collections whose deletes cannot be undone.
const permanenceSentence = (scope: McpxToolScope): string => {
	const permanent = slugsFor(scope, "delete").collections.filter(
		(slug) => scope.req.payload.collections[slug]?.config.trash !== true,
	);

	if (permanent.length === 0) {
		return " Documents move to trash.";
	}

	const sentence = ` Deletes in ${permanent.join(", ")} are permanent.`;

	return permanent.length === slugsFor(scope, "delete").collections.length
		? sentence
		: `${sentence} Other documents move to trash.`;
};

/*
 * A delete is held to `access.delete`, a trash move to `access.update` as
 * well, with the `data` a trash move sends. A query constraint must match the document.
 */
const mayDelete = async (
	req: PayloadRequest,
	target: CollectionRef,
): Promise<boolean> => {
	const { config } = target;
	const data = config.trash ? { deletedAt: new Date().toISOString() } : {};
	const rules = config.trash
		? [config.access.delete, config.access.update]
		: [config.access.delete];
	let where: Where = { id: { equals: target.id } };

	for (const rule of rules) {
		// v4's `executeAccess` requires `slug`; v3 ignores the extra key.
		const accessArgs = {
			id: target.id,
			data,
			disableErrors: true,
			req,
			slug: config.slug,
		};
		// eslint-disable-next-line no-await-in-loop
		const result = await executeAccess(accessArgs, rule);

		if (result === false) {
			return false;
		}

		if (typeof result === "object") {
			where = combineQueries(where, result);
		}
	}

	const { totalDocs } = await req.payload.count({
		collection: target.slug,
		where,
		overrideAccess: true,
		trash: true,
		req,
	});

	return totalDocs > 0;
};

/**
 * Deletes one collection document, or moves it to trash where the collection
 * enables it. Available where the config exposes `delete` and the request is
 * granted it.
 */
export const deleteDocument = defineMcpxTool({
	name: "deleteDocument",
	description: (scope) =>
		`Deletes one document. ${REFUSALS}${permanenceSentence(scope)}`,
	annotations: { destructiveHint: true, openWorldHint: false },
	isEnabled: (scope) => scope.collections.deletable.length > 0,
	inputSchema: (scope) => ({
		collection: stringEnum(scope.collections.deletable),
		id: idSchema,
		...expectedUpdatedAtShape,
	}),
	handler: async ({ args, scope }) => {
		const target: CollectionRef = {
			...resolveCollection(scope, args.collection, "delete"),
			id: args.id,
		};
		const { req } = scope;
		const { payload } = req;
		// Typed as required, but unset unless the collection enables it.
		const trash = (target.config.trash as boolean | undefined) ?? false;

		return await withTransaction(req, async () => {
			const doc = await readDraft(scope, {
				target,
				locale: undefined,
				trash: true,
			});

			if (doc["deletedAt"]) {
				return errorResult(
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

			if (!(await mayDelete(req, target))) {
				throw new Forbidden(req.t);
			}

			if (trash) {
				await payload.update({
					collection: target.slug,
					id: target.id,
					data: withTrashIntent({ deletedAt: new Date().toISOString() }),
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
