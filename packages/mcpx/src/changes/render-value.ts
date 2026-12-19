import { blockLabel, fieldLabel } from "./label-path.js";
import { isPlainObject, propOf } from "../guards.js";
import { translateStatic } from "../i18n.js";
import { blockForRow } from "../schema/index.js";

import type { Language } from "./label-path.js";
import type { DocumentId, ResolvedEntity } from "../entity.js";
import type {
	FlattenedBlock,
	FlattenedField,
	PayloadRequest,
	SanitizedCollectionConfig,
	SanitizedGlobalConfig,
} from "payload";

const RICH_TEXT_CHARS_LIMIT = 2000;

const ROW_KEYS = new Set(["id", "blockType", "blockName"]);

export interface RenderContext {
	req: PayloadRequest;
	language: Language;
	/**
	 * Reference placeholders and how each one reads, e.g. "new Tag from
	 * operation 1".
	 */
	refs: ReadonlyMap<DocumentId, string>;
}

/**
 * The singular label of a collection, or the label of a global.
 */
export const entityLabel = (
	entity: ResolvedEntity,
	language: Language,
): string =>
	(entity.kind === "collection"
		? translateStatic(entity.config.labels.singular, language)
		: translateStatic(entity.config.label, language)) ?? entity.slug;

/**
 * The value of the collection's `useAsTitle` field, where it is set and
 * holds text.
 */
export const documentTitle = (
	config: SanitizedCollectionConfig | SanitizedGlobalConfig,
	doc: Record<string, unknown> | undefined,
): string | undefined => {
	const useAsTitle =
		"useAsTitle" in config.admin ? config.admin.useAsTitle : undefined;
	const value =
		useAsTitle && useAsTitle !== "id" ? doc?.[useAsTitle] : undefined;

	return typeof value === "string" && value !== "" ? value : undefined;
};

/**
 * The text nodes of a Lexical state, one block-level node per line.
 */
export const plainText = (state: unknown): string => {
	const lines: string[] = [];

	const textOf = (node: unknown): string => {
		const text = propOf(node, "text");
		const children = propOf(node, "children");

		return typeof text === "string"
			? text
			: Array.isArray(children)
				? children.map(textOf).join("")
				: "";
	};

	const root = propOf(state, "root");
	const children = propOf(root, "children");

	for (const node of Array.isArray(children) ? children : []) {
		lines.push(textOf(node));
	}

	const text = lines.join("\n");

	return text.length > RICH_TEXT_CHARS_LIMIT
		? `${text.slice(0, RICH_TEXT_CHARS_LIMIT)}…`
		: text;
};

const isEmpty = (value: unknown): boolean =>
	value === undefined ||
	value === null ||
	value === "" ||
	(Array.isArray(value) && value.length === 0);

const optionLabel = (
	field: FlattenedField & { options: unknown[] },
	value: unknown,
	language: Language,
): string => {
	const option = field.options.find(
		(candidate) =>
			candidate === value ||
			(isPlainObject(candidate) && candidate["value"] === value),
	);

	return (
		(isPlainObject(option)
			? translateStatic(option["label"], language)
			: undefined) ?? String(value)
	);
};

// `Tag "press" (#4)`, or the reference's own wording.
const relatedLabel = async (
	ctx: RenderContext,
	relationTo: string,
	id: unknown,
	upload: boolean,
): Promise<string> => {
	if (typeof id !== "string" && typeof id !== "number") {
		return "unknown document";
	}

	const named = ctx.refs.get(id);

	if (named !== undefined) {
		return named;
	}

	const config = ctx.req.payload.collections[relationTo]?.config;

	if (!config) {
		return `#${String(id)}`;
	}

	const label = translateStatic(config.labels.singular, ctx.language);
	const doc = (await ctx.req.payload.findByID({
		collection: relationTo,
		id,
		depth: 0,
		overrideAccess: false,
		disableErrors: true,
		req: ctx.req,
	})) as null | Record<string, unknown>;
	const title = upload
		? (doc?.["filename"] as string | undefined)
		: documentTitle(config, doc ?? undefined);

	return `${label ?? relationTo}${title === undefined ? "" : ` "${title}"`} (#${String(id)})`;
};

const renderFields = async (
	ctx: RenderContext,
	fields: FlattenedField[],
	row: Record<string, unknown>,
): Promise<string> => {
	const parts: string[] = [];

	for (const [key, value] of Object.entries(row)) {
		const field = fields.find(
			(candidate) => "name" in candidate && candidate.name === key,
		);

		if (ROW_KEYS.has(key) || isEmpty(value)) {
			continue;
		}

		// eslint-disable-next-line no-await-in-loop
		const text = await renderValue(ctx, field, value);

		parts.push(
			field
				? `${fieldLabel(field, ctx.language)} "${text}"`
				: `${key} "${text}"`,
		);
	}

	return parts.join(", ");
};

/**
 * An array row or a block as one line: `CTA: Label "Read more"`.
 */
export const renderElement = async (
	ctx: RenderContext,
	element: { fields: FlattenedField[]; block?: FlattenedBlock },
	value: unknown,
): Promise<string> => {
	if (!isPlainObject(value)) {
		return String(value);
	}

	const fields = await renderFields(ctx, element.fields, value);

	return element.block
		? `${blockLabel(element.block, ctx.language)}${fields === "" ? "" : `: ${fields}`}`
		: fields;
};

/**
 * `value` as text for a reviewer: option labels, yes or no, related
 * documents by title, plain text for rich text.
 */
export const renderValue = async (
	ctx: RenderContext,
	field: FlattenedField | undefined,
	value: unknown,
): Promise<string> => {
	if (isEmpty(value)) {
		return "empty";
	}

	if (!field) {
		return typeof value === "string" ? value : JSON.stringify(value);
	}

	const many = async (
		render: (entry: unknown) => Promise<string>,
	): Promise<string> =>
		Array.isArray(value)
			? (await Promise.all(value.map(render))).join(", ")
			: await render(value);

	switch (field.type) {
		case "checkbox":
			return value === true ? "yes" : "no";
		case "select":
		case "radio":
			return await many((entry) =>
				Promise.resolve(optionLabel(field, entry, ctx.language)),
			);
		case "date":
			return typeof value === "string" || value instanceof Date
				? new Date(value).toISOString()
				: String(value);
		case "relationship":
		case "upload":
			return await many((entry) => {
				const { relationTo } = field;

				if (typeof relationTo === "string") {
					return relatedLabel(ctx, relationTo, entry, field.type === "upload");
				}

				return relatedLabel(
					ctx,
					String(propOf(entry, "relationTo")),
					propOf(entry, "value"),
					field.type === "upload",
				);
			});
		case "richText":
			return plainText(value);
		case "array":
			return await many((entry) =>
				isPlainObject(entry)
					? renderFields(ctx, field.flattenedFields, entry)
					: Promise.resolve(String(entry)),
			);
		case "blocks":
			return await many((entry) => {
				const block = blockForRow(ctx.req.payload.config, field, entry);

				return block
					? renderElement(ctx, { fields: block.flattenedFields, block }, entry)
					: Promise.resolve(JSON.stringify(entry));
			});
		case "group":
			return isPlainObject(value)
				? await renderFields(ctx, field.flattenedFields, value)
				: String(value);
		default:
			return typeof value === "string" || typeof value === "number"
				? String(value)
				: JSON.stringify(value);
	}
};
