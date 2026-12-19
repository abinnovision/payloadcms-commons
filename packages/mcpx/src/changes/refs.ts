import { isPlainObject } from "../guards.js";

import type { DocumentId } from "../entity.js";
import type { Payload } from "payload";

const REF_PATTERN = /^#(\d+)\/id$/;

/**
 * The op index a `{ "$ref": "#<index>/id" }` value points at, else
 * `undefined`. An object with other keys is no reference.
 */
export const refIndex = (value: unknown): number | undefined => {
	if (!isPlainObject(value) || Object.keys(value).length !== 1) {
		return undefined;
	}

	const match =
		typeof value["$ref"] === "string" ? REF_PATTERN.exec(value["$ref"]) : null;

	return match ? Number(match[1]) : undefined;
};

/**
 * `value` with every reference replaced by `replace(index)`.
 */
export const mapRefs = (
	value: unknown,
	replace: (index: number) => unknown,
): unknown => {
	const index = refIndex(value);

	if (index !== undefined) {
		return replace(index);
	}

	if (Array.isArray(value)) {
		return value.map((entry) => mapRefs(entry, replace));
	}

	if (isPlainObject(value)) {
		return Object.fromEntries(
			Object.entries(value).map(([key, entry]) => [
				key,
				mapRefs(entry, replace),
			]),
		);
	}

	return value;
};

/**
 * The op indices `value` references, in order of appearance.
 */
export const refsIn = (value: unknown): number[] => {
	const found: number[] = [];

	mapRefs(value, (index) => {
		found.push(index);

		return undefined;
	});

	return found;
};

/**
 * Stands in for the id op `index` creates in `collection` while nothing is
 * written: a value of the collection's id type that no real document has.
 */
export const refPlaceholder = (
	payload: Payload,
	collection: string,
	index: number,
): DocumentId =>
	(payload.collections[collection]?.customIDType ??
		payload.db.defaultIDType) === "number"
		? -(index + 1)
		: `mcpx-ref-${String(index)}`;
