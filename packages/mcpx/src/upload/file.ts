import { fileTypeFromBuffer } from "file-type";
import { APIError } from "payload";
import {
	hasDraftsEnabled,
	hasDraftValidationEnabled,
	validateMimeType,
} from "payload/shared";
import { z } from "zod";

import { hasFocalPoint } from "./focal-point.js";
import { issueGrant } from "../leases/grant.js";
import { leaseContext } from "../leases/lease.js";
import { publicOrigin } from "../request.js";
import { jsonResult, toolError } from "../result.js";
import { resolveDataPointer, SchemaError } from "../schema/index.js";
import { collectPublishBlockers } from "../write/publish-blockers.js";

import type {
	DocumentId,
	ResolvedCollection,
	ResolvedEntity,
} from "../entity.js";
import type { UploadFile } from "../leases/grant.js";
import type { McpxBuiltinEnv } from "../types.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { File, PayloadRequest, SanitizedConfig } from "payload";

const MAX_BYTES = 25 * 1024 * 1024;

// No path separator and no control character.
const FILENAME = /^[^/\\\p{Cc}]+$/u;

const MIME_TYPE = /^[\w.+-]+\/[\w.+-]+$/;

/*
 * Set by the upload endpoint only, so a tool sees bytes only on the request
 * that claimed a grant for exactly this call.
 */
const uploadedFiles = new WeakMap<PayloadRequest, File>();

const fileSchema = (maxBytes: number) =>
	z.strictObject({
		filename: z.string().max(255).regex(FILENAME),
		mimeType: z.string().max(255).regex(MIME_TYPE),
		size: z.number().int().min(1).max(maxBytes),
	});

/* eslint-disable-next-line @typescript-eslint/consistent-type-definitions */
type FileShape = {
	file: z.ZodOptional<ReturnType<typeof fileSchema>>;
};

/**
 * The largest file accepted: Payload's `upload.limits.fileSize` if set, and
 * never more than 25 MB, since the body is buffered.
 */
export const uploadMaxBytes = (config: SanitizedConfig): number =>
	Math.min(config.upload.limits?.fileSize ?? MAX_BYTES, MAX_BYTES);

/*
 * The file types `slug` accepts, or none: the `mimeTypes` option, else the
 * collection's `upload.mimeTypes`.
 */
const allowedMimeTypes = (env: McpxBuiltinEnv, slug: string): string[] => {
	if (!env.uploads) {
		return [];
	}

	const entity = env.exposure.collections.find(
		(candidate) => candidate.slug === slug,
	);

	return entity?.isUpload === true
		? (entity.mimeTypes ??
				env.req.payload.collections[slug]?.config.upload.mimeTypes ??
				[])
		: [];
};

/**
 * Whether `slug` takes files through MCP: an upload collection with
 * `upload.mimeTypes` or the `mimeTypes` option.
 */
export const acceptsFiles = (env: McpxBuiltinEnv, slug: string): boolean =>
	allowedMimeTypes(env, slug).length > 0;

/**
 * The collections among `slugs` that take files through MCP.
 */
export const fileSlugs = (env: McpxBuiltinEnv, slugs: string[]): string[] =>
	slugs.filter((slug) => acceptsFiles(env, slug));

/**
 * The `file` argument, present only when one of `collections` takes files.
 */
export const fileShape = (
	env: McpxBuiltinEnv,
	collections: string[],
	description: (slugs: string) => string,
): FileShape => {
	const slugs = fileSlugs(env, collections);

	// Unchecked because the runtime shape varies, as with `widen`.
	return (
		slugs.length === 0
			? {}
			: {
					file: fileSchema(uploadMaxBytes(env.req.payload.config))
						.optional()
						.describe(description(slugs.join(", "))),
				}
	) as FileShape;
};

/**
 * Throws for a `file` sent to an entity that does not accept one, or declared
 * with a type it does not accept. Payload stores the declared type, so it is
 * held to the same list as the content. Payload checks the content only
 * against the collection's own `upload.mimeTypes`, so under the `mimeTypes`
 * option the bytes must be of the declared type.
 */
export const assertAcceptsFile = async (
	env: McpxBuiltinEnv,
	target: ResolvedEntity,
	file: { mimeType: string },
): Promise<void> => {
	const mimeTypes =
		target.kind === "global" ? [] : allowedMimeTypes(env, target.slug);

	if (mimeTypes.length === 0) {
		throw new APIError(
			`"${target.slug}" does not accept files through MCP: it is not an upload collection, or it sets no upload.mimeTypes and no mimeTypes option.`,
			400,
		);
	}

	if (!validateMimeType(file.mimeType, mimeTypes)) {
		throw new APIError(
			`"${target.slug}" accepts only ${mimeTypes.join(", ")}, not "${file.mimeType}".`,
			400,
		);
	}

	const bytes = uploadedFile(env.req)?.data;
	const checkedHere = env.exposure.collections.some(
		(entity) => entity.slug === target.slug && entity.mimeTypes,
	);

	if (!bytes || !checkedHere) {
		return;
	}

	// Throws on some truncated files, which are refused like any unknown type.
	const content = await fileTypeFromBuffer(bytes).catch(() => undefined);

	if (content?.mime !== file.mimeType) {
		throw new APIError(
			`The content of the file is ${content?.mime ?? "of an unknown type"}, not "${file.mimeType}".`,
			400,
		);
	}
};

/**
 * Attaches the claimed bytes to the request the tool runs on.
 */
export const setUploadedFile = (req: PayloadRequest, file: File): void => {
	uploadedFiles.set(req, file);
};

/**
 * The bytes for this call, or `undefined` before they were sent.
 */
export const uploadedFile = (req: PayloadRequest): File | undefined =>
	uploadedFiles.get(req);

/*
 * Payload deletes the replaced file of a draft unless the latest version is
 * published. A draft that still references the published file would therefore
 * delete the file the live document serves.
 */
const sharesPublishedFile = async (
	req: PayloadRequest,
	entity: ResolvedCollection,
	id: DocumentId,
): Promise<boolean> => {
	if (!hasDraftsEnabled(entity.config)) {
		return false;
	}

	const read = {
		collection: entity.slug,
		id,
		depth: 0,
		overrideAccess: true,
		disableErrors: true,
		select: { filename: true, _status: true } as const,
		req,
	};
	const [latest, published] = (await Promise.all([
		req.payload.findByID({ ...read, draft: true }),
		req.payload.findByID({ ...read, draft: false }),
	])) as (null | Record<string, unknown>)[];

	return (
		latest?.["_status"] === "draft" &&
		published?.["_status"] === "published" &&
		latest["filename"] === published["filename"]
	);
};

/*
 * Whether a client could set the field at `path`. A field outside the client
 * surface (hidden, disabled, virtual) is left to hooks that may fill it.
 */
const isClientWritable = (
	env: McpxBuiltinEnv,
	target: { entity: ResolvedCollection; data: object },
	path: string,
): boolean => {
	try {
		const resolution = resolveDataPointer(env.req.payload.config, {
			ref: target.entity,
			doc: target.data,
			pointer: path,
		});

		return (
			resolution.readOnly !== true && resolution.descriptor?.readOnly !== true
		);
	} catch (error) {
		if (error instanceof SchemaError) {
			return false;
		}

		throw error;
	}
};

/**
 * Refuses a file write Payload would turn into data loss: a replace that
 * deletes the published file, or a write that fails validation after the old
 * file is gone. Payload validates only after it moves files, so the merged
 * data is validated here first wherever Payload will validate it, keeping only
 * failures the client can fix. Once the bytes are attached, Payload validates
 * with every hook and the file.
 */
export const fileWriteRefusal = async (
	env: McpxBuiltinEnv,
	target: { entity: ResolvedCollection; id?: DocumentId; data: object },
): Promise<CallToolResult | undefined> => {
	const { entity, id } = target;

	if (id !== undefined && (await sharesPublishedFile(env.req, entity, id))) {
		return toolError(
			"conflict",
			"The file was not replaced: the latest draft still uses the published file, which the replace would delete. Publish or discard the draft first.",
		);
	}

	if (
		uploadedFile(env.req) !== undefined ||
		(hasDraftsEnabled(entity.config) &&
			!hasDraftValidationEnabled(entity.config))
	) {
		return undefined;
	}

	const { blockers: found } = await collectPublishBlockers(env.req, {
		doc: { ...target.data, ...(id === undefined ? {} : { id }) },
		entity,
	});
	const blockers = found.filter((blocker) =>
		isClientWritable(env, target, blocker.path),
	);

	return blockers.length === 0
		? undefined
		: toolError(
				"invalid",
				"Nothing was written: the document fails validation.",
				{
					validationErrors: blockers,
				},
			);
};

const handoffUrl = (req: PayloadRequest, path: "file" | "upload"): string => {
	const url = new URL(publicOrigin(req));

	url.pathname = `${new URL(req.url ?? "").pathname.replace(/\/+$/, "")}/${path}`;

	return url.toString();
};

/**
 * Stores the call as a grant and returns where to PUT its file. Nothing else
 * is written: the PUT runs the same call again with the bytes attached.
 */
export const uploadHandoff = async (
	env: McpxBuiltinEnv,
	call: { tool: string; args: Record<string, unknown> & { file: UploadFile } },
): Promise<CallToolResult> => {
	const { req } = env;
	const { payload } = req;
	const { slug, ...owner } = leaseContext(req);
	// Before the grant, so a URL that fails to build leaves none behind.
	const url = handoffUrl(req, "upload");
	const { id, exp } = await issueGrant(payload, slug, {
		kind: "upload",
		...owner,
		tool: call.tool,
		args: call.args,
		file: call.args.file,
		locale: req.locale ?? null,
		fallbackLocale: req.fallbackLocale ?? null,
	});

	return jsonResult({
		upload: {
			url,
			method: "PUT",
			headers: {
				"content-type": call.args.file.mimeType,
				"x-mcpx-grant": id,
			},
			expiresAt: new Date(exp).toISOString(),
			maxBytes: uploadMaxBytes(payload.config),
		},
	});
};

/**
 * The upload collections whose files this connection may download. A collection
 * with its own top-level `download` field is left out, since the handoff
 * would overwrite it in the result.
 */
export const downloadSlugs = (env: McpxBuiltinEnv): string[] =>
	env.uploads
		? env.collections.readable.filter(
				(slug) =>
					env.exposure.collections.find((candidate) => candidate.slug === slug)
						?.isUpload === true &&
					!env.req.payload.collections[slug]?.config.flattenedFields.some(
						(field) => field.name === "download",
					),
			)
		: [];

/**
 * Stores a grant for the file of a document just read and returns where to
 * GET it.
 */
export const downloadHandoff = async (
	env: McpxBuiltinEnv,
	target: {
		collection: string;
		id: DocumentId;
		draft: boolean;
		locale: null | string;
	},
): Promise<Record<string, unknown>> => {
	const { req } = env;
	const { slug, ...owner } = leaseContext(req);
	const url = handoffUrl(req, "file");
	const { id, exp } = await issueGrant(req.payload, slug, {
		kind: "download",
		...owner,
		...target,
		fallbackLocale: req.fallbackLocale ?? null,
	});

	return {
		url,
		method: "GET",
		headers: { "x-mcpx-grant": id },
		expiresAt: new Date(exp).toISOString(),
	};
};

/**
 * The upload collections whose focal point this connection may set.
 */
export const focalPointSlugs = (env: McpxBuiltinEnv): string[] =>
	env.collections.writable.filter((slug) => {
		const config = env.req.payload.collections[slug]?.config;

		return config !== undefined && hasFocalPoint(config);
	});
