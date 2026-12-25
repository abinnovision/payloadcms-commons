# @abinnovision/payloadcms-dummy

![A bound mock-up of a site, its placeholder pages filled in and cross-referenced](https://raw.githubusercontent.com/abinnovision/payloadcms-commons/main/packages/dummy/assets/header.png)

Seeds a [Payload CMS](https://payloadcms.com/) database from code, so a development environment
has a site to click through and a test has content to read. In printing, a dummy is the mock-up
bound before the real run.

Every write is an upsert on a natural key such as a slug, so a second run changes nothing.
Documents reference each other by that key instead of by id. A document that somebody else saved
is [left alone](./docs/concepts.md#what-the-seed-owns).

## Install

```sh
yarn add --dev @abinnovision/payloadcms-dummy
```

| Peer      | Range                                | Needed for |
| --------- | ------------------------------------ | ---------- |
| `payload` | `>=3.88.0 <4 \|\| >=4.0.0-beta.2 <5` | everything |

ESM only, like Payload itself. There is no plugin to add to `payload.config.ts`.

## Setup

Declare the units, then run them from a script:

```ts
// src/seeds/index.ts
import { defineDummySeed } from "@abinnovision/payloadcms-dummy";

export const seeds = [
  defineDummySeed({
    id: "sections",
    run: async (ctx) => {
      await ctx.doc("sections", { slug: "journal", title: "Journal" });
    },
  }),
  defineDummySeed({
    id: "articles",
    dependsOn: ["sections"],
    run: async (ctx) => {
      await ctx.doc("articles", {
        slug: "hello-world",
        title: "Hello world",
        section: ctx.ref("sections", "journal"),
      });
    },
  }),
];
```

```ts
// src/seed.ts
import { runDummyCli } from "@abinnovision/payloadcms-dummy/cli";
import config from "@payload-config";
import { getPayload } from "payload";

import { seeds } from "./seeds";

/*
 * Top-level await, not a `main()` call: `payload run` stops once the module
 * finishes evaluating, so a floating promise never resumes.
 */
await runDummyCli({
  payload: () => getPayload({ config }),
  seeds,
  resetCollections: ["articles", "sections"],
});
```

```json
{ "scripts": { "seed": "payload run src/seed.ts --" } }
```

Keep the trailing `--`. Without it `payload run` swallows the flags, and `--fresh` silently does
nothing.

## Seed units

A unit has an `id`, an optional `dependsOn`, and either `run` or [`entries`](#entries). `run`
writes through its context:

| Call                                  | Does                                                                        |
| ------------------------------------- | --------------------------------------------------------------------------- |
| `ctx.doc(collection, data, options?)` | Upserts a document by its natural key and answers its id.                   |
| `ctx.upload(collection, path, data?)` | Uploads a local file, reusing the document for that basename.               |
| `ctx.global(slug, data, options?)`    | Writes a global.                                                            |
| `ctx.id(collection, key)`             | The id of a document from this run or the database. Fails if there is none. |
| `ctx.lookup(collection, key)`         | The same, but answers `undefined` if there is none.                         |

`ctx.doc` and `ctx.global` take `keepIfSet: "field"`, which leaves the document alone once that
field has a value. `ctx.doc` also takes `keepIfExists: true`, which creates the document once and
leaves it alone on later runs.

`ctx.payload` is the raw instance, for anything else. Payload 4's Local API enforces access by
default, so pass `overrideAccess: true` where a call should run as the system.

Units run in `dependsOn` order. A duplicate id, an unknown dependency or a cycle is refused before
the first write.

### Entries

A unit that is a list of documents can say so:

```ts
defineDummySeed({
  id: "sections",
  entries: (d) => [
    d.doc("sections", { slug: "journal", title: "Journal" }),
    d.doc("sections", { slug: "notes", title: "Notes" }),
  ],
});
```

`d` has `doc`, `upload`, `global`, `ref`, `polyRef` and `localized`, with the same arguments as on
`ctx`, but no `id`, `lookup` or `payload`. `entries` may be async. [`--plan`](#options) can only preview
units written this way.

## Natural keys

The key is the collection's unique field, if it has exactly one. Otherwise name a field, or
[several](./docs/recipes.md#a-key-made-of-several-fields):

```ts
await runDummySeeds({
  payload,
  seeds,
  naturalKeys: { articles: "slug", tags: "name" },
});
```

A run that writes to a collection without a clear key fails and names the candidates.

### Typed keys

Register the natural keys once, and TypeScript checks every key passed to `ref`, `polyRef`, `id`
and `lookup`:

```ts
// src/seeds/natural-keys.ts
import type { DummyNaturalKeys } from "@abinnovision/payloadcms-dummy";

export const naturalKeys = {
  articles: "slug",
  chapters: ["book", "number"],
} satisfies DummyNaturalKeys;

declare module "@abinnovision/payloadcms-dummy" {
  interface DummyRegister {
    naturalKeys: typeof naturalKeys;
  }
}
```

A typo, a missing field or a string for a key of several fields no longer compiles. Use
`satisfies`, because `const naturalKeys: DummyNaturalKeys` hides the field names and turns the
check off. Pass the same object to the run as `naturalKeys`.

## References

`ctx.ref(collection, key)` resolves to the document's id, for a relationship, a `hasMany` entry or
an upload field. `ctx.polyRef` resolves to `{ relationTo, value }`, for a polymorphic relationship
or a rich text link, and also takes a reference in place of the two arguments. Both work at any depth, in arrays, blocks and Lexical nodes. The `./lexical`
entrypoint has [builders for Lexical states](./docs/recipes.md#a-reference-inside-a-lexical-state).

A reference may point at a document that a later unit writes. The field is left out of the first
write, and the call is repeated once every unit has run, so two collections can reference each
other:

```ts
defineDummySeed({
  id: "authors",
  run: async (ctx) => {
    // Written by the "books" unit, which runs after this one.
    await ctx.doc("authors", {
      name: "Ada",
      featuredBook: ctx.ref("books", "Notes"),
    });
  },
});
```

A `required` field cannot wait. Payload refuses the first write, and the error names the reference
and the `dependsOn` that fixes it. A reference that never resolves fails the run and lists the keys
that exist.

## Localization

`dummyLocalized` builds the data once per configured locale and picks each value with `t`:

```ts
await ctx.doc(
  "posts",
  dummyLocalized((t) => ({
    title: t({ en: "The first post", de: "Der erste Beitrag" }),
  })),
);
```

Or name the extra locales in the same call:

```ts
await ctx.doc(
  "posts",
  { title: "The first post" },
  { locales: { de: { title: "Der erste Beitrag" } } },
);
```

An array in an override needs the same rows in the same order as in the default locale, because
[locales share them](./docs/concepts.md#localized-writes-and-shared-rows). A mismatch is refused.
On Payload 4 a locale the seed never writes
[stays unpublished](./docs/limitations.md#known-gaps).

## Hooks

Every seed write passes `context: { dummy: true }`. `isDummyWrite(req)` tells a hook about it, so
it can [skip revalidation or emails](./docs/integration.md#hooks-with-side-effects).

## Options

| Option             | Flag          | Default | Description                                                                        |
| ------------------ | ------------- | ------- | ---------------------------------------------------------------------------------- |
| `payload`          |               | none    | The initialised instance. A thunk, on the CLI.                                     |
| `seeds`            |               | none    | The declared units, in any order.                                                  |
| `naturalKeys`      |               | derived | The field or fields that identify a collection's documents.                        |
| `resetCollections` |               | `[]`    | What `fresh` empties, in reverse dependency order.                                 |
| `reporter`         |               | silent  | Receives progress. The CLI prints to the console.                                  |
| `force`            | `--force`     | `false` | Write every declared document, edited ones too, and resend upload files.           |
| `fresh`            | `--fresh`     | `false` | Delete `resetCollections` first. Implies `force`.                                  |
| `prune`            | `--prune`     | `false` | Delete documents the seed owns and no longer declares. Not with `only`.            |
| `plan`             | `--plan`      | `false` | Report what a run would do and write nothing. Not with `fresh`.                    |
| `only`             | `--only <id>` | all     | Run only these units, without their dependencies. Repeat the flag to name several. |

The CLI also has `--quiet` and `--help`. `runDummyCli` never rejects: a failed seed sets
`process.exitCode`, which stops a CI step.

## Upgrading to 2.0

**Run the seed once with `--force`.** A database seeded with 1.x has no records of what the seed
wrote, so every document counts as somebody else's and is kept. The forced run takes them over and
overwrites edits made to seeded documents, once:

```sh
yarn seed --force
```

On Payload 4, `--force` stops at an upload whose stored file is missing. Restore the file or delete
the document, then run again. With local storage, it also
[renames every uploaded file](./docs/limitations.md#known-gaps).

The other breaking changes:

| Change                                                    | What to do                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------ |
| A document saved since the last run is kept               | Pass `--force` in the script if the seed should win                      |
| An unchanged document is not written, so no hooks run     | Pass `--force` where hooks have to run every time                        |
| A missing `payload-kv` table fails the run                | Create and run the app's migrations                                      |
| `--fresh` writes every declared document and global       | Remove workarounds for kept globals pointing nowhere                     |
| `updated` counts less, `unchanged` is new, so are actions | Adjust code that reads tallies or reporter events                        |
| `DummyRef.key` may be an object                           | Adjust code that reads it as a string                                    |
| `DummySeed` is a union of `run` and `entries`             | Adjust code that calls `seed.run`, extends the type or uses `Omit` on it |

## Documentation

- [Concepts](./docs/concepts.md): what the seed owns, natural keys, references and the replay.
- [Integration](./docs/integration.md): the script, reset order, tests, reporters and hooks.
- [Recipes](./docs/recipes.md): circular references, Lexical, uploads, locales, `--plan`.
- [Limitations](./docs/limitations.md): what this does not do, and what to do instead.
- [Standards](./docs/standards.md): the rules for code in this package.

## License

Apache-2.0
