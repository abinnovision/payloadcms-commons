import { fieldIsHiddenOrDisabled, fieldIsVirtual } from "payload/shared";

import { SchemaError } from "./errors.js";
import { allowedNodeTypes, nodeOptions } from "./lexical.js";
import { joinPath, splitPath } from "./path.js";
import { propOf } from "../guards.js";
import { translateAny } from "../i18n.js";

import type { NodeOptions } from "./lexical.js";
import type { EntityRef } from "../entity.js";
import type { Translate } from "../i18n.js";
import type {
	Field,
	FlattenedBlock,
	FlattenedBlocksField,
	FlattenedField,
	RichTextField,
	SanitizedConfig,
	TabAsField,
} from "payload";

/**
 * One writable field, addressed relative to the node that declares it. `path`
 * is a JSON Pointer with every construct that does not nest in the stored
 * document already resolved, so replacing each {@link ARRAY_MARKER} with an
 * index gives a document pointer. Not inside rich text: a path there names the
 * node type (for a block node, its slug), while a document pointer enters the
 * state at `root` and walks `children` by index.
 */
export interface FieldDescriptor {
	blocks?: string[];
	description?: string;
	hasMany?: true;
	localized?: true;
	max?: number;
	maxLength?: number;
	maxRows?: number;
	min?: number;
	minLength?: number;
	minRows?: number;
	nodeOptions?: NodeOptions;
	nodes?: string[];
	options?: string[];
	path: string;
	readOnly?: true;
	relationTo?: string | string[];
	required?: true;
	type: string;
}

export const RESERVED_FIELD_NAMES: ReadonlySet<string> = new Set([
	"_status",
	"createdAt",
	"deletedAt",
	"id",
	"updatedAt",
]);

/**
 * Marks the element position of an array inside a descriptor path, where a
 * pointer into a document carries an index. Not a legal Payload field name,
 * and deliberately not `-`, which RFC 6901 already reads as "append here".
 */
export const ARRAY_MARKER = "*";

/**
 * The keys a row carries beside its fields.
 */
export const ROW_KEYS: ReadonlySet<string> = new Set([
	"blockName",
	"blockType",
	"id",
]);

/**
 * The blocks declared on a flattened field. Payload 3 keeps references in
 * `blockReferences`, Payload 4 declares everything in `blocks`.
 */
const declaredBlocks = (
	field: FlattenedBlocksField,
): (FlattenedBlock | string)[] => {
	const raw: unknown = field;
	const referenced = raw as { blockReferences?: (FlattenedBlock | string)[] };

	return referenced.blockReferences ?? field.blocks;
};

export const blockSlugsOf = (field: FlattenedBlocksField): string[] => [
	...new Set(
		declaredBlocks(field).map((block) =>
			typeof block === "string" ? block : block.slug,
		),
	),
];

/**
 * An inlined definition wins over the registry (`config.blocks`). A block's own
 * fields are identical wherever it appears, but the blocks its children accept
 * are not, so an inline definition must be read at its position.
 */
export const blockOf = (
	config: SanitizedConfig,
	field: FlattenedBlocksField,
	slug: string,
): FlattenedBlock | undefined => {
	const declared = declaredBlocks(field);

	const inline = declared.find(
		(block): block is FlattenedBlock =>
			typeof block !== "string" && block.slug === slug,
	);

	if (inline) {
		return inline;
	}

	return declared.includes(slug)
		? config.blocks?.find((block) => block.slug === slug)
		: undefined;
};

/**
 * Payload's `fieldIsHiddenOrDisabled` reads `hidden` and `admin.disabled`, not
 * `admin.hidden`, which its own upload base fields carry.
 */
export const adminFlag = (
	field: FlattenedField,
	key: "hidden" | "readOnly",
): boolean => "admin" in field && field.admin[key] === true;

export const blockForRow = (
	config: SanitizedConfig,
	field: FlattenedBlocksField,
	row: unknown,
): FlattenedBlock | undefined => {
	const slug = propOf(row, "blockType");

	return typeof slug === "string" ? blockOf(config, field, slug) : undefined;
};

export const requireBlock = (
	config: SanitizedConfig,
	field: FlattenedBlocksField,
	slug: string,
	at: string,
): FlattenedBlock => {
	const block = blockOf(config, field, slug);

	if (!block) {
		throw new SchemaError(
			`"${slug}" is not allowed at "${at}". Allowed: ${blockSlugsOf(field).join(", ")}`,
		);
	}

	return block;
};

// A field kept out of the admin panel is kept out of the MCP surface too.
const isSkipped = (field: FlattenedField): boolean =>
	!("name" in field) ||
	field.type === "join" ||
	RESERVED_FIELD_NAMES.has(field.name) ||
	fieldIsVirtual(field) ||
	adminFlag(field, "hidden") ||
	fieldIsHiddenOrDisabled(field as Field | TabAsField);

/*
 * Where one field sits in the walk: its resolved path, whether anything above
 * it is read-only, and the translator resolving its description.
 */
interface DescribeAt {
	path: string;
	readOnly: boolean;
	translate: Translate;
}

const describeBase = (
	field: FlattenedField,
	{ path, readOnly, translate }: DescribeAt,
): FieldDescriptor => {
	const description = translate(
		"admin" in field ? field.admin.description : undefined,
	);

	return {
		path,
		type: field.type,
		...(description === undefined ? {} : { description }),
		...("required" in field && field.required
			? { required: true as const }
			: {}),
		...("localized" in field && field.localized
			? { localized: true as const }
			: {}),
		...(readOnly ? { readOnly: true as const } : {}),
	};
};

const describeLeaf = (
	field: FlattenedField,
	at: DescribeAt,
): FieldDescriptor => {
	const descriptor = describeBase(field, at);

	if (field.type === "select" || field.type === "radio") {
		descriptor.options = field.options.map((option) =>
			typeof option === "string" ? option : option.value,
		);
	}

	if (field.type === "relationship" || field.type === "upload") {
		descriptor.relationTo = field.relationTo;
	}

	if (
		(field.type === "select" ||
			field.type === "relationship" ||
			field.type === "upload") &&
		field.hasMany === true
	) {
		descriptor.hasMany = true;
	}

	if (
		(field.type === "text" || field.type === "textarea") &&
		field.maxLength !== undefined
	) {
		descriptor.maxLength = field.maxLength;
	}

	if (
		(field.type === "text" || field.type === "textarea") &&
		field.minLength !== undefined
	) {
		descriptor.minLength = field.minLength;
	}

	if (field.type === "number" && field.max !== undefined) {
		descriptor.max = field.max;
	}

	if (field.type === "number" && field.min !== undefined) {
		descriptor.min = field.min;
	}

	if (field.type === "richText") {
		descriptor.nodes = allowedNodeTypes(field);

		const options = nodeOptions(field, descriptor.nodes);

		if (options) {
			descriptor.nodeOptions = options;
		}
	}

	return descriptor;
};

const withRows = (
	descriptor: FieldDescriptor,
	field: { maxRows?: number; minRows?: number },
): FieldDescriptor => ({
	...descriptor,
	...(field.minRows === undefined ? {} : { minRows: field.minRows }),
	...(field.maxRows === undefined ? {} : { maxRows: field.maxRows }),
});

/*
 * A container describes a position, not a value, so anything resolving a path
 * to something writable skips it. Only {@link nodeDescriber} reports one, to
 * carry what the container declares.
 */
const isContainer = (descriptor: FieldDescriptor): boolean =>
	descriptor.type === "array" ||
	descriptor.type === "group" ||
	descriptor.type === "tab";

/*
 * Whether a container declares anything a client could not infer from the
 * fields beneath it. A group that exists only to nest is not worth reporting.
 */
const isInformative = (descriptor: FieldDescriptor): boolean =>
	descriptor.description !== undefined ||
	descriptor.required === true ||
	descriptor.localized === true;

const FOCAL_POINT_DESCRIPTIONS: Readonly<Partial<Record<string, string>>> = {
	focalX:
		"Focal point, in whole percent of the width from the left edge. Changing it re-crops the image sizes.",
	focalY:
		"Focal point, in whole percent of the height from the top edge. Changing it re-crops the image sizes.",
};

/*
 * Payload hides the focal point fields of an upload collection like its other
 * upload base fields, but a client sets them to re-crop the image sizes. They
 * are told apart from declared fields by sitting at the top level beside
 * Payload's hidden `filename`.
 */
const isFocalPointField = (
	topLevel: FlattenedField[],
	field: FlattenedField,
): boolean =>
	field.type === "number" &&
	FOCAL_POINT_DESCRIPTIONS[field.name] !== undefined &&
	topLevel.some(
		(sibling) =>
			"name" in sibling &&
			sibling.name === "filename" &&
			sibling.type === "text" &&
			adminFlag(sibling, "hidden"),
	);

// Keyed on fields alone, so only the default translator is cached.
const describedByFields = new WeakMap<FlattenedField[], FieldDescriptor[]>();

const describeWith = (
	fields: FlattenedField[],
	translate: Translate,
): FieldDescriptor[] => {
	const walk = (
		current: FlattenedField[],
		prefix: readonly string[],
		parentReadOnly: boolean,
	): FieldDescriptor[] =>
		current.flatMap((field): FieldDescriptor[] => {
			const focalPoint =
				prefix.length === 0 && isFocalPointField(current, field)
					? FOCAL_POINT_DESCRIPTIONS[field.name]
					: undefined;

			if (focalPoint !== undefined) {
				return [
					{
						...describeLeaf(field, {
							path: joinPath([field.name]),
							readOnly: false,
							translate,
						}),
						description: focalPoint,
						min: 0,
						max: 100,
					},
				];
			}

			if (isSkipped(field)) {
				return [];
			}

			const readOnly = parentReadOnly || adminFlag(field, "readOnly");
			const path = [...prefix, field.name];
			const at = { path: joinPath(path), readOnly, translate };

			if (field.type === "tab" || field.type === "group") {
				const own = describeBase(field, at);

				return [
					...(isInformative(own) ? [own] : []),
					...walk(field.flattenedFields, path, readOnly),
				];
			}

			if (field.type === "array") {
				return [
					withRows(describeBase(field, at), field),
					...walk(field.flattenedFields, [...path, ARRAY_MARKER], readOnly),
				];
			}

			if (field.type === "blocks") {
				return [
					withRows(
						{ ...describeBase(field, at), blocks: blockSlugsOf(field) },
						field,
					),
				];
			}

			return [describeLeaf(field, at)];
		});

	return walk(fields, [], false);
};

/**
 * Named tabs, groups and arrays add a path segment and are described
 * themselves only when they declare something of their own: an array always,
 * since its row counts live nowhere else. The walk stops at every blocks field
 * and names the slugs, so a node's size follows the number of blocks it
 * allows, not their definitions. Omitting `translate` costs language
 * selection, never the description itself.
 */
export const describeFields = (
	fields: FlattenedField[],
	translate: Translate = translateAny,
): FieldDescriptor[] => {
	if (translate !== translateAny) {
		return describeWith(fields, translate);
	}

	let described = describedByFields.get(fields);

	if (!described) {
		described = describeWith(fields, translate);
		describedByFields.set(fields, described);
	}

	return described;
};

/**
 * The descriptors that address a value, which every walk resolving a path
 * against a document needs. Containers are left out, since only
 * {@link nodeDescriber} reports one.
 */
export const describeAddressableFields = (
	fields: FlattenedField[],
): FieldDescriptor[] =>
	describeFields(fields).filter((descriptor) => !isContainer(descriptor));

/**
 * The addressable descriptors under `prefix`, with their paths split relative
 * to it.
 */
export const descriptorsUnder = (
	fields: FlattenedField[],
	prefix: readonly string[],
): Relative[] =>
	describeAddressableFields(fields).flatMap((descriptor) => {
		const parts = splitPath(descriptor.path);

		return prefix.every((part, offset) => part === parts[offset])
			? [{ descriptor, parts: parts.slice(prefix.length) }]
			: [];
	});

interface FieldOfType {
	blocks: FlattenedBlocksField;
	richText: RichTextField;
}

export const findFieldAt = <T extends keyof FieldOfType>(
	fields: FlattenedField[],
	path: readonly string[],
	type: T,
): FieldOfType[T] | undefined => {
	for (const field of fields) {
		if (!("name" in field) || field.name !== path[0]) {
			continue;
		}

		if (field.type === type && path.length === 1) {
			return field as FieldOfType[T];
		}

		if (field.type === "tab" || field.type === "group") {
			return findFieldAt(field.flattenedFields, path.slice(1), type);
		}

		if (field.type === "array" && path[1] === ARRAY_MARKER) {
			return findFieldAt(field.flattenedFields, path.slice(2), type);
		}
	}

	return undefined;
};

interface Relative {
	descriptor: FieldDescriptor;
	parts: string[];
}

// The descriptor with the longest path the leading segments consume.
export const longestMatch = (
	descriptors: FieldDescriptor[],
	segments: readonly string[],
	eq: (part: string, segment: string | undefined) => boolean,
): Relative | undefined =>
	descriptors
		.map((descriptor) => ({ descriptor, parts: splitPath(descriptor.path) }))
		.filter(({ parts }) =>
			parts.every((part, offset) => eq(part, segments[offset])),
		)
		.sort((left, right) => right.parts.length - left.parts.length)[0];

type KeyClass =
	| { kind: "none" }
	| { descriptor: FieldDescriptor; kind: "leaf" }
	| { kind: "group" | "rows"; prefix: string[] };

export const classifyKey = (
	relative: Relative[],
	prefix: readonly string[],
	key: string,
): KeyClass => {
	const candidates = relative.filter(({ parts }) => parts[0] === key);
	const exact = candidates.find(({ parts }) => parts.length === 1);

	if (exact) {
		return { descriptor: exact.descriptor, kind: "leaf" };
	}

	if (candidates.length === 0) {
		return { kind: "none" };
	}

	return candidates.some(({ parts }) => parts[1] === ARRAY_MARKER)
		? { kind: "rows", prefix: [...prefix, key, ARRAY_MARKER] }
		: { kind: "group", prefix: [...prefix, key] };
};

/**
 * The part of a sanitized config the schema walkers consume. Collection and
 * global configs both satisfy it, so `schemaOf` needs no cast and no caller has
 * to narrow.
 */
export interface EntitySchema {
	fields: Field[];
	flattenedFields: FlattenedField[];
	slug: string;
}

/**
 * Looks up the sanitized config for a collection or global as an
 * {@link EntitySchema}. Throws on an unknown slug instead of returning
 * undefined: a reference reaching here was already checked against the
 * connection's scopes, so a miss means the config changed underneath it.
 */
export const schemaOf = (
	config: SanitizedConfig,
	ref: EntityRef,
): EntitySchema => {
	const found =
		ref.kind === "collection"
			? config.collections.find((candidate) => candidate.slug === ref.slug)
			: config.globals.find((candidate) => candidate.slug === ref.slug);

	if (!found) {
		throw new Error(`Unknown ${ref.kind} "${ref.slug}".`);
	}

	return found;
};
