import { APIError } from "payload";
import { Pointer } from "rfc6902";
import { z } from "zod";

import { identityOf, resolveDocument } from "./document.js";
import {
	depthShape,
	idSchema,
	idShape,
	localeOf,
	localeShape,
	READ_LOCALE_DESCRIPTION,
	reaches,
	slugsFor,
	entityShape,
	widen,
} from "./shared.js";
import {
	diffDocuments,
	loadPublished,
	loadVersion,
	readLive,
} from "./versions.js";
import { defineBuiltinTool } from "../define-tool.js";
import { jsonResult, toolError } from "../result.js";
import {
	findFieldAt,
	JSON_POINTER_PATTERN,
	lexicalOutline,
	prototypeSegmentProblem,
	resolveDataPointer,
	SchemaError,
	splitPath,
} from "../schema/index.js";
import { downloadHandoff, downloadSlugs } from "../upload/file.js";
import { imageContent, imageSlugs } from "../upload/image.js";

import type { DocumentId, ResolvedEntity } from "../entity.js";
import type { VersionRead } from "./versions.js";
import type { McpxBuiltinEnv } from "../types.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const OUTLINE_ERROR =
	'"outline" applies to a rich text field; give "path" for one.';

const VERSION_PARAGRAPH = `

"versionId" and "diffFrom" work where findVersions does. To revert, call getDocument with the old version as "versionId", the version findVersions marks "latest" as "diffFrom" and the locale you will write, then apply the returned "patch" with patchDocument.`;

const DESCRIPTION = `Reads one document or global, or with "path" only the value at that pointer. Returns the latest draft by default, with the "updatedAt" a write takes as "expectedUpdatedAt".`;

// Refuses `versionId` and `diffFrom` where they cannot apply.
const assertVersionArgs = (
	env: McpxBuiltinEnv,
	target: ResolvedEntity,
	args: {
		draft?: boolean | undefined;
		versionId?: DocumentId | undefined;
		diffFrom?: DocumentId | undefined;
		outline?: boolean | undefined;
	},
): void => {
	if (args.versionId === undefined && args.diffFrom === undefined) {
		return;
	}

	const { collections, globals } = slugsFor(env, "versions");
	const versioned = target.kind === "collection" ? collections : globals;

	if (!versioned.includes(target.slug)) {
		throw new APIError(
			`"${target.slug}" does not expose version history.`,
			400,
		);
	}

	if (args.versionId !== undefined && args.draft !== undefined) {
		throw new APIError('Pass either "versionId" or "draft", not both.', 400);
	}

	if (args.diffFrom !== undefined && args.outline) {
		throw new APIError('"outline" cannot be combined with "diffFrom".', 400);
	}
};

const diffResult = async (
	env: McpxBuiltinEnv,
	read: VersionRead,
	diff: {
		from: DocumentId;
		to: DocumentId | undefined;
		pointer: Pointer | undefined;
	},
	doc: Record<string, unknown>,
): Promise<CallToolResult> => {
	const from =
		diff.from === "published"
			? await loadPublished(env, read)
			: await loadVersion(env, read, diff.from);

	if (!from) {
		return toolError(
			"notFound",
			diff.from === "published"
				? `"${read.target.slug}" has no published version to diff from.`
				: `Version "${String(diff.from)}" not found.`,
		);
	}

	return jsonResult({
		from: from.id,
		to: diff.to ?? "current",
		...(diff.pointer === undefined ? {} : { path: diff.pointer.toString() }),
		patch: diffDocuments(from.version, doc, diff.pointer),
	});
};

// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
type VersionShape = {
	versionId: z.ZodOptional<typeof idSchema>;
	diffFrom: z.ZodOptional<typeof idSchema>;
};

/*
 * Left out for a request that reaches no entity with exposed versions, so the
 * client is never offered what the refusal would answer.
 */
const versionShape = (env: McpxBuiltinEnv): VersionShape => {
	if (!reaches(env, "versions")) {
		return widen<VersionShape>({});
	}

	return widen<VersionShape>({
		versionId: idSchema
			.optional()
			.describe('From findVersions. Not with "draft".'),
		diffFrom: idSchema
			.optional()
			.describe(
				'Version id, or "published" for the newest version published in any locale. Returns {from, to, patch}, the JSON Patch from that version to what is read.',
			),
	});
};

// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
type DownloadShape = {
	download: z.ZodOptional<z.ZodLiteral<true>>;
};

// Left out for a request that can download no file.
const downloadShape = (env: McpxBuiltinEnv): DownloadShape => {
	const slugs = downloadSlugs(env);

	return widen<DownloadShape>(
		slugs.length === 0
			? {}
			: {
					download: z
						.literal(true)
						.optional()
						.describe(
							`Only for ${slugs.join(", ")}. Adds "download": GET its "url" with its "headers" once, within 5 minutes, for the file. Not with "path", "versionId" or "diffFrom".`,
						),
				},
	);
};

// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
type ImageShape = {
	image: z.ZodOptional<z.ZodLiteral<true>>;
};

// Left out for a request that can view no image.
const imageShape = (env: McpxBuiltinEnv): ImageShape => {
	const slugs = imageSlugs(env);

	return widen<ImageShape>(
		slugs.length === 0
			? {}
			: {
					image: z
						.literal(true)
						.optional()
						.describe(
							`Only for ${slugs.join(", ")}. Adds the image as image content.`,
						),
				},
	);
};

// Refuses `download` or `image` where it cannot apply.
const assertFileArgs = (
	env: McpxBuiltinEnv,
	target: ResolvedEntity,
	args: {
		path?: string | undefined;
		versionId?: DocumentId | undefined;
		diffFrom?: DocumentId | undefined;
		download?: true | undefined;
		image?: true | undefined;
	},
): void => {
	const options = [
		...(args.download
			? [
					{
						name: "download",
						slugs: downloadSlugs(env),
						none: "file to download",
					},
				]
			: []),
		...(args.image
			? [{ name: "image", slugs: imageSlugs(env), none: "image to show" }]
			: []),
	];

	for (const option of options) {
		if (target.kind === "global" || !option.slugs.includes(target.slug)) {
			throw new APIError(`"${target.slug}" has no ${option.none}.`, 400);
		}

		if (
			args.path !== undefined ||
			args.versionId !== undefined ||
			args.diffFrom !== undefined
		) {
			throw new APIError(
				`"${option.name}" cannot be combined with "path", "versionId" or "diffFrom".`,
				400,
			);
		}
	}
};

// The document with a handoff for its file, or a refusal when it has none.
const withDownload = async (
	env: McpxBuiltinEnv,
	doc: Record<string, unknown>,
	target: Parameters<typeof downloadHandoff>[1],
): Promise<CallToolResult> =>
	typeof doc["filename"] === "string"
		? jsonResult({ ...doc, download: await downloadHandoff(env, target) })
		: toolError("notFound", "This document has no file to download.");

// The result with the document's image appended, or a refusal when it has none.
const withImage = async (
	env: McpxBuiltinEnv,
	collection: string,
	doc: Record<string, unknown>,
	result: CallToolResult,
): Promise<CallToolResult> => {
	if (result.isError) {
		return result;
	}

	const image = await imageContent(env, collection, doc);

	return image
		? { ...result, content: [...result.content, image] }
		: toolError("notFound", "This document has no image to show.");
};

/**
 * With `path` the handler returns the subtree plus the `id`, `_status` and
 * `updatedAt` a client needs to write back, so reading one branch still gives
 * the `expectedUpdatedAt` timestamp without a second call.
 */
export const getDocument = defineBuiltinTool({
	name: "getDocument",
	description: (env) =>
		reaches(env, "versions") ? DESCRIPTION + VERSION_PARAGRAPH : DESCRIPTION,
	annotations: { readOnlyHint: true, openWorldHint: false },
	available: (env) => reaches(env, "read"),
	inputSchema: (env) => ({
		...entityShape(env, "read"),
		...idShape(env, "read"),
		path: z
			.string()
			.regex(JSON_POINTER_PATTERN)
			.optional()
			.describe('e.g. "/layout/sections/0".'),
		...depthShape(env),
		...localeShape(env, {
			required: false,
			description: READ_LOCALE_DESCRIPTION,
		}),
		draft: z
			.boolean()
			.optional()
			.describe("Default true. false reads the published version."),
		outline: z
			.boolean()
			.optional()
			.describe(
				'With "path" at a rich text field: list each node\'s pointer, type, "version" and text.',
			),
		...versionShape(env),
		...downloadShape(env),
		...imageShape(env),
	}),
	handler: async ({ args, env }) => {
		const target = resolveDocument(env, args, "read");

		assertVersionArgs(env, target, args);

		assertFileArgs(env, target, args);

		const prototyped = args.path
			? prototypeSegmentProblem(args.path)
			: undefined;

		if (prototyped !== undefined) {
			return toolError("invalid", prototyped);
		}

		let pointer: Pointer | undefined;

		try {
			pointer = args.path ? Pointer.fromJSON(args.path) : undefined;
		} catch {
			return toolError(
				"invalid",
				`"${String(args.path)}" is not a valid JSON pointer.`,
			);
		}

		const read = {
			target,
			depth: args.depth ?? 0,
			locale: localeOf(env, args.locale),
		};
		const doc =
			args.versionId === undefined
				? await readLive(env, read, { draft: args.draft ?? true })
				: (await loadVersion(env, read, args.versionId))?.version;

		if (!doc) {
			return toolError(
				"notFound",
				`Version "${String(args.versionId)}" not found.`,
			);
		}

		if (args.diffFrom !== undefined) {
			return await diffResult(
				env,
				read,
				{ from: args.diffFrom, to: args.versionId, pointer },
				doc,
			);
		}

		if (pointer === undefined) {
			if (args.outline) {
				return toolError("invalid", OUTLINE_ERROR);
			}

			const result =
				args.download && args.id !== undefined
					? await withDownload(env, doc, {
							collection: target.slug,
							id: args.id,
							draft: args.draft ?? true,
							locale: read.locale ?? null,
						})
					: jsonResult(doc);

			return args.image
				? await withImage(env, target.slug, doc, result)
				: result;
		}

		const path = pointer.toString();
		const value = pointer.get(doc) as unknown;

		const envelope = {
			...identityOf(target),
			status: doc["_status"],
			updatedAt: doc["updatedAt"],
			path,
		};

		if (!args.outline) {
			return jsonResult({ ...envelope, value });
		}

		// The resolver throws for a path no field answers to.
		let resolution;

		try {
			resolution = resolveDataPointer(env.req.payload.config, {
				doc,
				pointer: path,
				ref: target,
			});
		} catch (error) {
			if (!(error instanceof SchemaError)) {
				throw error;
			}

			return toolError("invalid", error.message);
		}

		/*
		 * A pointer that continues into the editor state resolves to the same
		 * descriptor, and outlining a node of it would return nothing.
		 */
		const field =
			resolution.descriptor?.type === "richText" && !resolution.lexical
				? findFieldAt(
						resolution.fields,
						splitPath(resolution.descriptor.path),
						"richText",
					)
				: undefined;

		if (!field) {
			return toolError("invalid", OUTLINE_ERROR);
		}

		return jsonResult({
			...envelope,
			outline: lexicalOutline(value, path, field),
		});
	},
});
