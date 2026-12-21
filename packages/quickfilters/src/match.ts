import { transformWhereQuery } from "payload/shared";

import type { Where } from "payload";

const isIndexKeys = (keys: string[]): boolean =>
	keys.length > 0 && keys.every((key, index) => key === String(index));

/*
 * Brings a typed `where` and a qs-parsed one to the same shape: qs yields
 * strings for every scalar and index objects for arrays longer than 20.
 */
const normalize = (value: unknown): unknown => {
	if (value instanceof Date) {
		return value.toISOString();
	}

	if (Array.isArray(value)) {
		return value.map(normalize);
	}

	if (value !== null && typeof value === "object") {
		const entries = Object.entries(value);

		return isIndexKeys(entries.map(([key]) => key))
			? entries.map(([, item]) => normalize(item))
			: Object.fromEntries(
					entries.map(([key, item]) => [key, normalize(item)]),
				);
	}

	return typeof value === "number" || typeof value === "boolean"
		? String(value)
		: value;
};

const canonical = (where: Where | undefined): string =>
	JSON.stringify(
		normalize(transformWhereQuery(where ?? {})),
		(_, value: unknown) =>
			value !== null && typeof value === "object" && !Array.isArray(value)
				? Object.fromEntries(
						Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
					)
				: value,
	);

/** Whether a preset `where` equals the active one, as typed or as parsed from the URL. */
export const isSameWhere = (
	a: Where | undefined,
	b: Where | undefined,
): boolean => canonical(a) === canonical(b);
