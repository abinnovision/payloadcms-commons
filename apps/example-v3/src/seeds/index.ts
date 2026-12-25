import { articlesSeed } from "./articles";
import { pagesSeed } from "./pages";
import { postsSeed } from "./posts";
import { mappingSeed, siteSettingsSeed } from "./settings";
import { sectionsSeed, tagsSeed, usersSeed } from "./taxonomy";

import type { DummySeed } from "@abinnovision/payloadcms-dummy";

/**
 * Enough content to exercise every package at once.
 *
 * Written in this order.
 */
export const seeds: readonly DummySeed[] = [
	usersSeed,
	tagsSeed,
	sectionsSeed,
	postsSeed,
	articlesSeed,
	pagesSeed,
	siteSettingsSeed,
	mappingSeed,
];
