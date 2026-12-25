import { fail } from "./errors.js";

import type { DummySeed } from "./types.js";

/**
 * Checks the declared seeds and narrows them to the named ones, keeping their
 * order.
 *
 * The seeds left out are not needed to run the others: a ref falls back to the
 * database, which is what makes running one seed against an already seeded
 * database useful.
 *
 * @param seeds The seeds in run order.
 * @param only The ids to keep, or undefined to keep all.
 */
export const selectSeeds = (
	seeds: readonly DummySeed[],
	only: readonly string[] | undefined,
): readonly DummySeed[] => {
	const ids = new Set<string>();

	for (const { id } of seeds) {
		if (id === "") {
			fail("A seed has an empty id.");
		}

		if (ids.has(id)) {
			fail(`Seed id "${id}" is declared twice.`);
		}

		ids.add(id);
	}

	if (!only || only.length === 0) {
		return seeds;
	}

	for (const id of only) {
		if (!ids.has(id)) {
			fail(`No seed named "${id}". Declared seeds: ${[...ids].join(", ")}.`);
		}
	}

	return seeds.filter((seed) => only.includes(seed.id));
};
