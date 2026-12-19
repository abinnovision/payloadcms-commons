import { isPlainObject } from "../guards.js";
import { translateStatic } from "../i18n.js";
import { blockForRow, isIndexSegment, splitPath } from "../schema/index.js";

import type { EntityRef } from "../entity.js";
import type {
	FlattenedBlock,
	FlattenedField,
	PayloadRequest,
	SanitizedConfig,
} from "payload";

export type Language = Pick<
	PayloadRequest["i18n"],
	"fallbackLanguage" | "language"
>;

/**
 * Where a document pointer lands: the field it names or runs into, the label
 * path down to it, and what is left of the pointer below that field.
 */
export interface LabelledPointer {
	/**
	 * Labels from the root, e.g. `["Items", "Row 2", "Heading"]`.
	 */
	labels: string[];
	/**
	 * The last field passed, unset where the pointer names no field.
	 */
	field?: FlattenedField;
	/**
	 * The pointer up to and including `field`.
	 */
	fieldPointer: string;
	/**
	 * Segments past `field`, such as an index into a `hasMany` value.
	 */
	rest: string[];
	/**
	 * Set where the pointer ends on an array row or a block.
	 */
	element?: { fields: FlattenedField[]; block?: FlattenedBlock };
}

const words = (name: string): string =>
	name
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/[_-]+/g, " ")
		.replace(/^./, (first) => first.toUpperCase());

/**
 * A field's label in `language`, else its name in words.
 */
export const fieldLabel = (field: FlattenedField, language: Language): string =>
	("label" in field ? translateStatic(field.label, language) : undefined) ??
	words(field.name);

export const blockLabel = (block: FlattenedBlock, language: Language): string =>
	translateStatic(block.labels?.singular, language) ?? words(block.slug);

/**
 * Follows `pointer` through `doc`, naming each field, array row and block on
 * the way. Stops at a field that does not nest, such as rich text or a
 * relationship.
 */
export const labelPath = (
	config: SanitizedConfig,
	ref: EntityRef,
	doc: unknown,
	pointer: string,
	language: Language,
): LabelledPointer => {
	const entity =
		ref.kind === "collection"
			? config.collections.find((candidate) => candidate.slug === ref.slug)
			: config.globals.find((candidate) => candidate.slug === ref.slug);
	const segments = splitPath(pointer);
	const labels: string[] = [];
	const consumed: string[] = [];
	let fields = entity?.flattenedFields ?? [];
	let data: unknown = doc;
	let last: FlattenedField | undefined;

	const result = (element?: LabelledPointer["element"]): LabelledPointer => ({
		labels,
		...(last ? { field: last } : {}),
		fieldPointer: consumed.length === 0 ? "" : `/${consumed.join("/")}`,
		rest: segments,
		...(element ? { element } : {}),
	});

	while (segments.length > 0) {
		const name = segments[0]!;
		const field = fields.find(
			(candidate) => "name" in candidate && candidate.name === name,
		);

		if (!field) {
			break;
		}

		segments.shift();
		consumed.push(name);
		labels.push(fieldLabel(field, language));
		last = field;
		data = isPlainObject(data) ? data[name] : undefined;

		if (field.type === "group" || field.type === "tab") {
			fields = field.flattenedFields;
			continue;
		}

		if (
			(field.type !== "array" && field.type !== "blocks") ||
			!isIndexSegment(segments[0] ?? "")
		) {
			break;
		}

		const index = Number(segments.shift());
		const row: unknown = Array.isArray(data) ? data[index] : undefined;

		consumed.push(String(index));
		data = row;

		if (field.type === "array") {
			labels.push(`Row ${String(index + 1)}`);
			fields = field.flattenedFields;
		} else {
			const block = blockForRow(config, field, row);

			labels.push(
				`Block ${String(index + 1)}${block ? ` (${blockLabel(block, language)})` : ""}`,
			);
			fields = block?.flattenedFields ?? [];

			if (segments.length === 0) {
				return result({ fields, ...(block ? { block } : {}) });
			}

			continue;
		}

		if (segments.length === 0) {
			return result({ fields });
		}
	}

	return result();
};
