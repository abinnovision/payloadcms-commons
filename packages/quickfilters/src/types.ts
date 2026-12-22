import type { I18nClient } from "@payloadcms/translations";
import type {
	LabelFunction,
	Payload,
	ServerProps,
	StaticLabel,
	Where,
} from "payload";

/** What a dynamic `where` receives: the list slot's server props. */
export interface QuickFilterWhereArgs {
	payload: Payload;
	user: ServerProps["user"];
	locale?: ServerProps["locale"] | undefined;
	i18n: I18nClient;
	collectionSlug: string;
}

export interface QuickFilter {
	/** Stable id, used for React keys, deep links (`?quickFilter=<key>`) and `default`. */
	key: string;
	label: StaticLabel | LabelFunction;
	where: Where | ((args: QuickFilterWhereArgs) => Promise<Where> | Where);
	/** Applied when the list opens unfiltered. At most one per collection. */
	default?: boolean;
	/** Field path to group the list by; a `-` prefix sorts descending. See the README. */
	groupBy?: string;
	/** Leaves the button out. Not access control: the same `where` still works from the URL. */
	hidden?:
		boolean | ((args: QuickFilterWhereArgs) => Promise<boolean> | boolean);
}

declare module "payload" {
	interface CollectionCustom {
		quickFilters?: QuickFilter[];
	}
}
