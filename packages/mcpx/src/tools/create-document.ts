import { APIError } from "payload";
import { z } from "zod";

import { resolveCollection, writtenResult } from "./document.js";
import {
	liveWriteSentence,
	localeOf,
	localeShape,
	patchOnlySlugs,
	slugEnum,
	slugsFor,
} from "./shared.js";
import { defineBuiltinTool } from "../define-tool.js";
import { definedProps } from "../guards.js";
import { toolError } from "../result.js";
import { validateWriteValue } from "../schema/index.js";
import {
	assertAcceptsFile,
	fileShape,
	fileWriteRefusal,
	uploadedFile,
	uploadHandoff,
} from "../upload/file.js";
import { focalPointWrite, uploadEditsRequest } from "../upload/focal-point.js";
import { stripRowIds } from "../write/row-ids.js";

import type { DocumentId } from "../entity.js";
import type { McpxBuiltinEnv } from "../types.js";

// Names the writable slugs this tool leaves out, so the gap reads as intent.
const uploadSentence = (env: McpxBuiltinEnv): string => {
	const slugs = patchOnlySlugs(env);

	return slugs.length === 0
		? ""
		: ` Documents in ${slugs.join(", ")} are files and cannot be created here. Upload the file in the admin panel, then edit its fields with patchDocument.`;
};

const DESCRIPTION = (env: McpxBuiltinEnv): string =>
	`Creates a document in a collection. Use it only when the document does not exist yet. Returns "id", "status", "updatedAt" and, if any, "publishBlockers". "publishBlockersUnavailable" means that check failed. "data" may leave required fields empty for patchDocument to fill later, except in a collection whose listCapabilities entry has "draftValidation" true or "drafts" false. A field describeSchema does not list is refused, and "id" is always assigned. The response links the document with "adminUrl" and "previewUrl".

${liveWriteSentence(env, "create")}${uploadSentence(env)}`;

/**
 * Collection-only, because a global always exists. A create in an upload
 * collection needs `file`: the call then returns an upload grant, and the PUT
 * to it runs the call again with the bytes.
 *
 * The seed is checked against the collection's fields first, so an unknown key
 * is refused along with its valid siblings. Row ids in the seed are stripped
 * and a top-level `id` is refused. The new document is re-read privileged to
 * collect publish blockers, so an incomplete seed still succeeds and returns a
 * checklist.
 */
export const createDocument = defineBuiltinTool({
	name: "createDocument",
	description: DESCRIPTION,
	annotations: {
		readOnlyHint: false,
		destructiveHint: false,
		idempotentHint: false,
		openWorldHint: false,
	},
	available: (env) => slugsFor(env, "create").collections.length > 0,
	inputSchema: (env) => ({
		collection: slugEnum(slugsFor(env, "create").collections),
		...localeShape(env, {
			required: true,
			description: 'Locale of the localized fields in "data".',
		}),
		data: z
			.record(z.string(), z.unknown())
			.describe('Field values by name, e.g. {"title":"Home","slug":"home"}.'),
		...fileShape(
			env,
			env.collections.creatable,
			(slugs) =>
				`Required in ${slugs}. The call returns an "upload" for the bytes instead of writing.`,
		),
	}),
	handler: async ({ args, env }) => {
		const target = resolveCollection(env, args.collection, "create");

		const { payload } = env.req;
		const locale = localeOf(env, args.locale);
		const { file } = args;

		if (file !== undefined) {
			await assertAcceptsFile(env, target, file);
		} else if (
			env.exposure.collections.some(
				(entity) => entity.slug === target.slug && entity.isUpload,
			)
		) {
			throw new APIError(
				`"${target.slug}" stores files, so "file" is required.`,
				400,
			);
		}

		/*
		 * A top-level id is Payload's to assign. The shape walker accepts `id` at
		 * every level, for row ids a client echoes back, so a supplied one is
		 * refused here instead of silently dropped.
		 */
		if (Object.hasOwn(args.data, "id")) {
			return toolError("invalid", "Nothing was created.", {
				problems: ["/id: Payload assigns the id; it cannot be supplied."],
			});
		}

		const problems = validateWriteValue(
			payload.config,
			{
				pointer: "",
				resolution: { fields: target.config.flattenedFields, prefix: [] },
			},
			args.data,
		);

		if (problems.length > 0) {
			return toolError("invalid", "Nothing was created.", { problems });
		}

		const write = focalPointWrite(target.config, {}, args.data);

		if ("problems" in write) {
			return toolError("invalid", "Nothing was created.", {
				problems: write.problems,
			});
		}

		const bytes = uploadedFile(env.req);

		if (file !== undefined) {
			const refusal = await fileWriteRefusal(env, {
				entity: target,
				data: args.data,
			});

			if (refusal) {
				return refusal;
			}

			if (!bytes) {
				return await uploadHandoff(env, {
					tool: "createDocument",
					args: { ...args, file },
				});
			}
		}

		const created = (await payload.create({
			collection: args.collection,
			data: stripRowIds(write.data),
			depth: 0,
			draft: true,
			overrideAccess: false,
			req: uploadEditsRequest(env.req, write.focalPoint),
			...definedProps({ locale, file: bytes }),
		})) as Record<string, unknown>;

		return await writtenResult(env, {
			target: { ...target, id: created["id"] as DocumentId },
			locale,
		});
	},
});
