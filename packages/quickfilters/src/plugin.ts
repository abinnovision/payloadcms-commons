import type { QuickFilter } from "./types.js";
import type { CollectionConfig, Config, Plugin } from "payload";

/** Import path of the list component; it must match the `./rsc` export. */
export const QUICK_FILTERS_COMPONENT =
	"@abinnovision/payloadcms-quickfilters/rsc#QuickFilters";

const translations = {
	en: { quickFilters: { all: "All", label: "Quick filters" } },
	de: { quickFilters: { all: "Alle", label: "Schnellfilter" } },
};

const fail = (collection: string, message: string): never => {
	throw new Error(`[payloadcms-quickfilters] ${collection}: ${message}`);
};

const validate = (slug: string, filters: QuickFilter[]): void => {
	const keys = new Set<string>();

	for (const filter of filters) {
		if (typeof filter.key !== "string" || filter.key === "") {
			fail(slug, "every quick filter needs a non-empty string `key`.");
		}

		if (keys.has(filter.key)) {
			fail(slug, `duplicate quick filter key "${filter.key}".`);
		}

		keys.add(filter.key);

		if (!filter.label) {
			fail(slug, `quick filter "${filter.key}" needs a \`label\`.`);
		}

		if (
			filter.groupBy !== undefined &&
			(typeof filter.groupBy !== "string" ||
				filter.groupBy.replace(/^-/, "") === "")
		) {
			fail(
				slug,
				`quick filter "${filter.key}" needs a non-empty field path as \`groupBy\`.`,
			);
		}
	}

	if (filters.filter((filter) => filter.default).length > 1) {
		fail(slug, "at most one quick filter can set `default: true`.");
	}
};

const withBar = (collection: CollectionConfig): CollectionConfig => {
	const filters = collection.custom?.quickFilters;

	if (!filters?.length) {
		return collection;
	}

	validate(collection.slug, filters);

	const existing = collection.admin?.components?.beforeListTable ?? [];

	if (existing.includes(QUICK_FILTERS_COMPONENT)) {
		return collection;
	}

	return {
		...collection,
		admin: {
			...collection.admin,
			components: {
				...collection.admin?.components,
				beforeListTable: [QUICK_FILTERS_COMPONENT, ...existing],
			},
		},
	};
};

/** Adds the quick filter bar to every collection that sets `custom.quickFilters`. */
export const quickFiltersPlugin = (): Plugin => {
	const plugin = (config: Config): Config => {
		const app = (config.i18n?.translations ?? {}) as Record<
			string,
			Record<string, unknown> | undefined
		>;
		const merged = { ...app };

		// The app's own keys win over the defaults.
		for (const [language, ours] of Object.entries(translations)) {
			merged[language] = {
				...app[language],
				quickFilters: {
					...ours.quickFilters,
					...(app[language]?.["quickFilters"] as object | undefined),
				},
			};
		}

		return {
			...config,
			...(config.collections && {
				collections: config.collections.map(withBar),
			}),
			i18n: { ...config.i18n, translations: merged },
		};
	};

	plugin.slug = "quickfilters";

	return plugin;
};
