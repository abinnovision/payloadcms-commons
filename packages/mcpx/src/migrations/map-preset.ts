import {
	BUILTIN_PRESETS,
	OPERATION_IDS,
	presetCapabilities,
	resolveCapabilities,
} from "../capabilities.js";
import { isPlainObject, propOf } from "../guards.js";

import type { NormalizedOptions } from "../options.js";

/**
 * The built-in preset a 2.x key maps to, with what the mapping changed:
 * `widened` lists operations the preset grants that the key had unticked,
 * `narrowed` the ticked operations no preset carries. Both as
 * `collections.<slug>.<operation>`, `globals.<slug>.<operation>` or
 * `tools.<name>`.
 */
export interface PresetMapping {
	preset: (typeof BUILTIN_PRESETS)[number];
	widened: string[];
	narrowed: string[];
}

// The index in BUILTIN_PRESETS of the smallest preset covering each operation; tools need the last.
const LEVEL = { read: 0, write: 1, publish: 1, delete: 2 } as const;

const ticked = (group: unknown, name: string): boolean =>
	isPlainObject(group) && group[name] === true;

/**
 * Maps the stored checkboxes of a 2.x key to the smallest covering built-in
 * preset: any tool or delete gives `everything`, else any write or publish
 * gives `write`, else `read`. Only what the config exposes counts, so a
 * column dropped since 2.x reads as unticked. `deleteUnattended` no longer
 * exists and is always narrowed.
 */
export const mapPreset = (
	options: NormalizedOptions,
	stored: unknown,
): PresetMapping => {
	const had = new Set<string>();
	const narrowed: string[] = [];
	let level: 0 | 1 | 2 = 0;

	for (const namespace of ["collections", "globals"] as const) {
		for (const entity of options[namespace]) {
			const group = propOf(propOf(stored, namespace), entity.fieldName);

			for (const operation of OPERATION_IDS) {
				if (entity[operation] && ticked(group, operation)) {
					had.add(`${namespace}.${entity.slug}.${operation}`);
					level = LEVEL[operation] > level ? LEVEL[operation] : level;
				}
			}

			if (ticked(group, "deleteUnattended")) {
				narrowed.push(`${namespace}.${entity.slug}.deleteUnattended`);
			}
		}
	}

	for (const tool of options.tools) {
		if (ticked(propOf(stored, "tools"), tool.name)) {
			had.add(`tools.${tool.name}`);
			level = 2;
		}
	}

	const preset = BUILTIN_PRESETS[level];

	const granted = resolveCapabilities(
		options,
		presetCapabilities(options, preset),
	);
	const widened = [
		...(["collections", "globals"] as const).flatMap((namespace) =>
			Object.entries(granted[namespace]).flatMap(([slug, grant]) =>
				OPERATION_IDS.filter((operation) => grant[operation]).map(
					(operation) => `${namespace}.${slug}.${operation}`,
				),
			),
		),
		...Object.entries(granted.tools)
			.filter(([, on]) => on)
			.map(([name]) => `tools.${name}`),
	].filter((path) => !had.has(path));

	return { preset, widened, narrowed };
};
