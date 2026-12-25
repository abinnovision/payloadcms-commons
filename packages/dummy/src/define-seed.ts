import type { DummySeed } from "./types.js";

/**
 * Declares one seed. Identity only, so its entries are checked where they are
 * written.
 *
 * @param seed The seed's id and what it writes.
 */
export const defineDummySeed = (seed: DummySeed): DummySeed => seed;
