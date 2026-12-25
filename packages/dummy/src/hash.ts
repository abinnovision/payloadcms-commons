import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { isDummyRef } from "./ref.js";
import { isPlainObject } from "./walk.js";

import type { DummyFile, DummyRef } from "./types.js";

/** Answers what identifies a ref's target, or undefined while it is open. */
type Target = (ref: DummyRef) => unknown;

const canonical = (value: unknown, target: Target): unknown => {
	const resolved = isDummyRef(value) ? target(value) : undefined;

	if (isDummyRef(value) && resolved !== undefined) {
		return [value.__dummyRef, value.collection, resolved];
	}

	if (Array.isArray(value)) {
		return value.map((entry) => canonical(entry, target));
	}

	if (!isPlainObject(value)) {
		return value;
	}

	return Object.fromEntries(
		Object.keys(value)
			.sort()
			.map((key) => [key, canonical(value[key], target)]),
	);
};

/**
 * Hashes seed data by content: the order of object keys does not matter, a date
 * equals its ISO string and an undefined value equals an absent one.
 *
 * @param value The data, ref tokens included.
 * @param target Hashes a ref by what this answers instead of by its key.
 */
export const hash = (
	value: unknown,
	target: Target = () => undefined,
): string =>
	createHash("sha256")
		.update(JSON.stringify(canonical(value, target)))
		.digest("hex");

/** Hashes the bytes of a local file, or of one from memory. */
export const hashFile = async (file: DummyFile | string): Promise<string> =>
	createHash("sha256")
		.update(typeof file === "string" ? await readFile(file) : file.data)
		.digest("hex");
