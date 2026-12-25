import { defineDummySeed } from "../../src/define-seed.js";

import type { DummySeed } from "../../src/types.js";

/** A run's only seed, for a spec about what one unit writes. */
export const content = (
	entries: DummySeed["entries"],
	id = "content",
): readonly DummySeed[] => [defineDummySeed({ id, entries })];
