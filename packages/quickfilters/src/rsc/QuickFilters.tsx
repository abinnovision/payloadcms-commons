import { resolveQuickFilters } from "./resolve.js";
import { QuickFiltersBar } from "../client/QuickFiltersBar.js";

import type { BeforeListTableServerProps } from "payload";

export const QuickFilters = async ({
	collectionSlug,
	payload,
	user,
	locale,
	i18n,
	searchParams,
}: BeforeListTableServerProps) => {
	const filters =
		payload.collections[collectionSlug]?.config.custom.quickFilters;

	if (!filters?.length) {
		return null;
	}

	const {
		filters: resolved,
		defaultKey,
		initial,
	} = await resolveQuickFilters(filters, {
		payload,
		user,
		locale,
		i18n,
		collectionSlug,
		searchParams,
	});

	return (
		<QuickFiltersBar
			filters={resolved}
			defaultKey={defaultKey}
			allLabel={i18n.t("quickFilters:all" as never)}
			ariaLabel={i18n.t("quickFilters:label" as never)}
			initial={initial}
		/>
	);
};
