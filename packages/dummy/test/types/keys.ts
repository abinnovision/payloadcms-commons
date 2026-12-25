/*
 * Compiled, never run. A registration applies to a whole program, so this one
 * has a tsconfig of its own. The example apps register through the package.
 */
import { doc, upload } from "../../src/entries.js";
import { polyRef, ref } from "../../src/ref.js";

import type {
	DummyCallContext,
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

const book = ref("books", "Notes");

export const chapter = ref("chapters", { book, number: 1, part: null });

polyRef("chapters", { book, number: 1, part: "one" });
polyRef(chapter);

// @ts-expect-error -- a typo in a field
ref("chapters", { book, numbr: 1, part: null });
// @ts-expect-error -- a field is missing
ref("chapters", { book, number: 1 });
// @ts-expect-error -- a value of the wrong type
ref("chapters", { book, number: "1", part: null });
// @ts-expect-error -- null where the field is required
ref("chapters", { book, number: null, part: null });
// @ts-expect-error -- a string for a key of several fields
polyRef("chapters", "Notes");
// @ts-expect-error -- an object for a key of one field
ref("books", { title: "Notes" });

upload("books", {
	name: "a.txt",
	data: Buffer.from("a"),
	mimetype: "text/plain",
});
// @ts-expect-error -- a file from memory without its bytes
upload("books", { name: "a.txt", mimetype: "text/plain" });

doc(
	"books",
	{ title: "Notes" },
	// @ts-expect-error -- a string for a key of several fields
	{ user: ref("chapters", "Notes") },
);

export const read = async (ctx: DummyCallContext): Promise<number> => {
	// @ts-expect-error -- a field is missing
	await ctx.id("chapters", { book });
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
