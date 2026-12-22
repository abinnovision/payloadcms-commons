import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { getPayload } from "payload";

import { buildFixtureConfig } from "../../fixtures/config.js";

import type {
	CollectionConfig,
	DatabaseAdapterObj,
	GlobalConfig,
	Payload,
	SanitizedConfig,
	Where,
} from "payload";

type StoredFields = Record<string, unknown> & { id: number | string };

/**
 * A valid one-pixel PNG.
 *
 * Real bytes, so Payload's upload pipeline can read the file. The fixture
 * upload collection declares no `imageSizes`, so no image processor is needed
 * and `sharp` stays out of this package.
 */
export const PIXEL =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AARAAD/wH+BQAAAABJRU5ErkJggg==";

const scratch: string[] = [];

/**
 * Writes {@link PIXEL} to a throwaway directory and answers its path.
 *
 * @param name The file's basename.
 * @param trailer Appended after the image, for the same picture in other bytes.
 */
export const writePixelFile = (name = "pixel.png", trailer = ""): string => {
	const dir = mkdtempSync(path.join(tmpdir(), "payloadcms-dummy-"));

	scratch.push(dir);

	const file = path.join(dir, name);

	writeFileSync(
		file,
		Buffer.concat([Buffer.from(PIXEL, "base64"), Buffer.from(trailer)]),
	);

	return file;
};

/** Removes every directory {@link writePixelFile} made. */
export const cleanScratch = (): void => {
	for (const dir of scratch.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
};

export interface Booted {
	config: SanitizedConfig;
	payload: Payload;
}

/**
 * Boots Payload on an in-memory database, unless the spec brings its own.
 *
 * `getPayload` caches by `key`, so a spec that boots a different config must
 * pass its own or it silently reuses another spec's instance.
 *
 * @param args A cache key, and what the spec needs besides the fixture config.
 */
export const bootPayload = async ({
	key,
	...overrides
}: {
	key: string;
	collections?: CollectionConfig[];
	db?: DatabaseAdapterObj;
	globals?: GlobalConfig[];
}): Promise<Booted> => {
	const config = await buildFixtureConfig(overrides);
	const payload = await getPayload({ config, key });

	return { config, payload };
};

/**
 * Every document and global, for comparing one run against the next.
 *
 * `locale: "all"` so a localized field's other locales are part of the
 * comparison, and depth 0 so a relationship reads as the id it stores.
 */
export const storedState = async (
	payload: Payload,
	args: { collections: string[]; globals?: string[] },
): Promise<Record<string, unknown>> => {
	const state: Record<string, unknown> = {};

	for (const collection of args.collections) {
		// eslint-disable-next-line no-await-in-loop -- a snapshot reads each collection in turn
		const found = await payload.find({
			collection: collection as never,
			depth: 0,
			limit: 0,
			pagination: false,
			locale: "all",
			overrideAccess: true,
			sort: "id",
		});

		state[collection] = found.docs.map((doc) => {
			const { updatedAt, createdAt, ...rest } = doc as Record<string, unknown>;

			void updatedAt;
			void createdAt;

			return rest;
		});
	}

	for (const global of args.globals ?? []) {
		// eslint-disable-next-line no-await-in-loop -- a snapshot reads each global in turn
		const found = (await payload.findGlobal({
			slug: global as never,
			depth: 0,
			locale: "all",
			overrideAccess: true,
		})) as Record<string, unknown>;
		const { updatedAt, createdAt, ...rest } = found;

		void updatedAt;
		void createdAt;
		state[`global:${global}`] = rest;
	}

	return state;
};

/** Collects the reporter events a run produced, for asserting on outcomes. */
export const recorder = (): {
	reporter: {
		wrote: (event: unknown) => void;
		undeclared: (event: unknown) => void;
		warned: (event: unknown) => void;
	};
	events: unknown[];
	undeclared: unknown[];
	warnings: string[];
} => {
	const events: unknown[] = [];
	const undeclared: unknown[] = [];
	const warnings: string[] = [];

	return {
		reporter: {
			wrote: (event) => events.push(event),
			undeclared: (event) => undeclared.push(event),
			warned: (event) => warnings.push((event as { message: string }).message),
		},
		events,
		undeclared,
		warnings,
	};
};

/** The documents matching a query, live or trashed, as Payload stores them. */
export const findAll = async (
	payload: Payload,
	collection: string,
	where: Where = {},
	locale = "en",
): Promise<StoredFields[]> => {
	const found = await payload.find({
		collection,
		where,
		locale,
		depth: 0,
		pagination: false,
		trash: true,
		overrideAccess: true,
	});

	return found.docs;
};

/** The first of {@link findAll}, for a query that must match one document. */
export const findOne = async (
	...args: Parameters<typeof findAll>
): Promise<StoredFields> => {
	const [first] = await findAll(...args);

	if (first === undefined) {
		throw new Error(
			`nothing in "${args[1]}" matches ${JSON.stringify(args[2])}`,
		);
	}

	return first;
};

/** Saves a document the way a person does in the admin panel. */
export const edit = async (
	payload: Payload,
	collection: string,
	id: number | string,
	data: Record<string, unknown>,
	args: { draft?: boolean; locale?: string } = {},
): Promise<void> => {
	await payload.update({
		collection,
		id,
		data,
		depth: 0,
		overrideAccess: true,
		...args,
	});
};
