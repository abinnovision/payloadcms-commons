/*
 * Compiled, never run. A registration applies to a whole program, so this one
 * has a tsconfig of its own. The example apps register through the package.
 */
import { dummyPolyRef, dummyRef } from "../../src/ref.js";

import type {
	DummyContext,
	DummyKey,
	DummyKeyUnder,
	DummyNaturalKeys,
} from "../../src/types.js";

interface Dated {
	id: number;
	createdAt: string;
	updatedAt: string;
}

interface Book extends Dated {
	title: string;
}

interface Chapter extends Dated {
	book: Book | number;
	number: number;
	part?: string | null;
}

declare module "payload" {
	export interface GeneratedTypes {
		collections: { books: Book; chapters: Chapter };
	}
}

export const naturalKeys = {
	chapters: ["book", "number", "part"],
} satisfies DummyNaturalKeys;

declare module "../../src/types.js" {
	interface DummyRegister {
		naturalKeys: typeof naturalKeys;
	}
}

const book = dummyRef("books", "Notes");

export const chapter = dummyRef("chapters", { book, number: 1, part: null });

dummyPolyRef("chapters", { book, number: 1, part: "one" });
dummyPolyRef(chapter);

// @ts-expect-error -- a typo in a field
dummyRef("chapters", { book, numbr: 1, part: null });
// @ts-expect-error -- a field is missing
dummyRef("chapters", { book, number: 1 });
// @ts-expect-error -- a value of the wrong type
dummyRef("chapters", { book, number: "1", part: null });
// @ts-expect-error -- null where the field is required
dummyRef("chapters", { book, number: null, part: null });
// @ts-expect-error -- a string for a key of several fields
dummyPolyRef("chapters", "Notes");
// @ts-expect-error -- an object for a key of one field
dummyRef("books", { title: "Notes" });

export const read = async (ctx: DummyContext): Promise<number> => {
	// @ts-expect-error -- a field is missing
	await ctx.lookup("chapters", { book });
	// @ts-expect-error -- an object for a key of one field
	await ctx.id("books", { title: "Notes" });

	return await ctx.id("books", "Notes");
};

type Equal<A, B> = [A, B] extends [B, A] ? true : false;

/** Without a registration, or with one an annotation widened, any key is fine. */
export const loose: [
	Equal<DummyKeyUnder<unknown, "chapters">, DummyKey>,
	Equal<DummyKeyUnder<DummyNaturalKeys, "chapters">, DummyKey>,
	Equal<
		DummyKeyUnder<DummyNaturalKeys & { books: "title" }, "chapters">,
		DummyKey
	>,
] = [true, true, true];

/** The id of a lookup and of a write go into one variable. */
export const ensure = async (ctx: DummyContext): Promise<void> => {
	let id = await ctx.lookup("books", "Notes");

	id ??= await ctx.doc("books", { title: "Notes" });
	await ctx.payload.delete({
		collection: "books",
		where: { id: { equals: id } },
	});
};

export const wrapped = (
	ctx: DummyContext,
	...args: Parameters<DummyContext["polyRef"]>
): unknown => ctx.polyRef(...args);
