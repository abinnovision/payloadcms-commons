import { getTranslation } from "@payloadcms/translations";

import type { QuickFilter, QuickFilterWhereArgs } from "../types.js";
import type { Where } from "payload";

export interface ResolvedQuickFilter {
	key: string;
	label: string;
	where: Where;
	groupBy?: string;
}

export interface ResolvedQuickFilters {
	filters: ResolvedQuickFilter[];
	defaultKey?: string | undefined;
	/** `where` and `groupBy` to apply on mount, and whether to drop an unknown `quickFilter` param. */
	initial: {
		where?: Where | undefined;
		groupBy?: string | undefined;
		strip: boolean;
	};
}

export interface ResolveArgs extends QuickFilterWhereArgs {
	searchParams?: Record<string, string | string[] | undefined> | undefined;
}

/** Search params arrive flat from the framework, so a `where` shows up as `where[...]` keys. */
const hasWhereParam = (searchParams: ResolveArgs["searchParams"]): boolean =>
	Object.keys(searchParams ?? {}).some(
		(key) => key === "where" || key.startsWith("where["),
	);

export const resolveQuickFilters = async (
	filters: QuickFilter[],
	args: ResolveArgs,
): Promise<ResolvedQuickFilters> => {
	const { searchParams, ...whereArgs } = args;
	const settled = await Promise.all(
		filters.map(async (filter): Promise<ResolvedQuickFilter | undefined> => {
			try {
				const hidden =
					typeof filter.hidden === "function"
						? await filter.hidden(whereArgs)
						: filter.hidden;

				if (hidden) {
					return undefined;
				}

				return {
					key: filter.key,
					label: getTranslation(filter.label, args.i18n),
					where:
						typeof filter.where === "function"
							? await filter.where(whereArgs)
							: filter.where,
					...(filter.groupBy !== undefined && { groupBy: filter.groupBy }),
				};
			} catch (error) {
				args.payload.logger.error(
					{ err: error },
					`[payloadcms-quickfilters] Skipped quick filter "${filter.key}" on "${args.collectionSlug}".`,
				);

				return undefined;
			}
		}),
	);
	const resolved = settled.filter((filter) => filter !== undefined);

	const defaultKey = filters.find((filter) => filter.default)?.key;
	const linkKey = searchParams?.["quickFilter"];
	const linked =
		typeof linkKey === "string"
			? resolved.find((filter) => filter.key === linkKey)
			: undefined;
	const fallback = hasWhereParam(searchParams)
		? undefined
		: resolved.find((filter) => filter.key === defaultKey);

	return {
		filters: resolved,
		defaultKey: resolved.some((filter) => filter.key === defaultKey)
			? defaultKey
			: undefined,
		initial: {
			where: (linked ?? fallback)?.where,
			groupBy: (linked ?? fallback)?.groupBy,
			strip: linkKey !== undefined,
		},
	};
};
