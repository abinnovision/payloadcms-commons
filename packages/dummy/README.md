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

Declare the seeds, then run them from a script:

```ts
// src/seeds/index.ts
import { defineDummySeed, doc, ref } from "@abinnovision/payloadcms-dummy";

export const seeds = [
  defineDummySeed({
    id: "sections",
    entries: () => [doc("sections", { slug: "journal", title: "Journal" })],
  }),
  defineDummySeed({
    id: "articles",
    entries: () => [
      doc("articles", {
        slug: "hello-world",
        title: "Hello world",
        section: ref("sections", "journal"),
      }),
    ],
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

## Seeds

A seed has an `id` and `entries`, a function that returns the list of what to write. It may be
async. Seeds run in the order of the array, and so do the entries in each.

| Entry                             | Does                                                     |
| --------------------------------- | -------------------------------------------------------- |
| `doc(collection, data, options?)` | Upserts a document by its natural key.                   |
| `upload(collection, file, data?)` | Uploads a file, reusing the document for that name.      |
| `global(slug, data)`              | Writes a global.                                         |
| `call(name, run)`                 | Runs [your own code](#your-own-code) between two writes. |

These are plain functions, so a helper that builds entries or data can live in any file:

```ts
const tag = (name: string) => doc("tags", { name });

defineDummySeed({
  id: "tags",
  entries: () => ["news", "guides", "releases"].map(tag),
});
```

The `options` of `doc`:

| Option         | Does                                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `keepIfExists` | Creates the document once and leaves it alone on later runs.                                                                     |
| `user`         | A reference to the account that hooks see as `req.user`, for a hook that [sets the author](./docs/recipes.md#writing-as-a-user). |
| `context`      | Added to the request context that hooks see.                                                                                     |

`upload` takes the path of a local file, or a [file from memory](./docs/recipes.md#a-generated-file).

All `entries` are read before the first write, so an error in one stops the run before it changes
anything.

### Your own code

`call` is for what a list of documents cannot express, such as a service of your app that creates
documents itself:

```ts
defineDummySeed({
  id: "orders",
  entries: () => [
    doc("customers", { email: "ada@example.com" }),
    call("place an order", async ({ payload, id }) => {
      const customer = await id("customers", "ada@example.com");
      const { totalDocs } = await payload.count({
        collection: "orders",
        where: { customer: { equals: customer } },
        overrideAccess: true,
      });

      if (totalDocs === 0) {
        await placeOrder(payload, { customer });
      }
    }),
  ],
});
```

`id` answers the id of a document from this run or the database, and fails if there is none.
`payload` is the raw instance. Payload 4's Local API enforces access by default, so pass
`overrideAccess: true` where the code should run as the system.

A call runs on every seed run, hence the check whether its work is already done.
[`--plan`](#options) names it but does not run it.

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

Register the natural keys once, and TypeScript checks every key passed to `ref`, `polyRef` and
the `id` of a call:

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

`ref(collection, key)` resolves to the document's id, for a relationship, a `hasMany` entry or an
upload field. `polyRef` resolves to `{ relationTo, value }`, for a polymorphic relationship or a
rich text link, and also takes a reference in place of the two arguments. Both work at any depth, in
arrays, blocks and Lexical nodes. The `./lexical` entrypoint has
[builders for Lexical states](./docs/recipes.md#a-reference-inside-a-lexical-state).

A reference may point at a document that a later entry writes. The field is left out of the first
write, and the entry is repeated once every seed has run, so two collections can reference each
other:

```ts
defineDummySeed({
  id: "authors",
  entries: () => [
    // Written by the "books" seed, which runs after this one.
    doc("authors", { name: "Ada", featuredBook: ref("books", "Notes") }),
  ],
});
```

A `required` field cannot wait. Payload refuses the first write, and the error names the reference
whose entry has to move up. A reference that never resolves fails the run and lists the keys
that exist.

## Localization

`localized` builds the data of a `doc`, `upload` or `global` once per configured locale and picks each value
with `t`:

```ts
doc(
  "posts",
  localized((t) => ({
    title: t({ en: "The first post", de: "Der erste Beitrag" }),
  })),
);
```

A locale without a value gets the default locale's.

An array needs the same rows in the same order in every locale, because
[locales share them](./docs/concepts.md#localized-writes-and-shared-rows). A mismatch is refused.
On Payload 4, data without `localized`
[publishes only the default locale](./docs/limitations.md#known-gaps).

## Hooks

Every seed write passes `context: { dummy: true }`, next to what the entry adds. `isDummyWrite(req)` tells a hook about it, so
it can [skip revalidation or emails](./docs/integration.md#hooks-with-side-effects).

## Options

| Option             | Flag          | Default | Description                                                              |
| ------------------ | ------------- | ------- | ------------------------------------------------------------------------ |
| `payload`          |               | none    | The initialised instance. A thunk, on the CLI.                           |
| `seeds`            |               | none    | The seeds, in the order they run.                                        |
| `naturalKeys`      |               | derived | The field or fields that identify a collection's documents.              |
| `resetCollections` |               | `[]`    | What `fresh` empties, in this order.                                     |
| `reporter`         |               | silent  | Receives progress. The CLI prints to the console.                        |
| `force`            | `--force`     | `false` | Write every declared document, edited ones too, and resend upload files. |
| `fresh`            | `--fresh`     | `false` | Delete `resetCollections` first. Implies `force`.                        |
| `prune`            | `--prune`     | `false` | Delete documents the seed owns and no longer declares. Not with `only`.  |
| `plan`             | `--plan`      | `false` | Report what a run would do and write nothing. Not with `fresh`.          |
| `only`             | `--only <id>` | all     | Run only these seeds. Repeat the flag to name several.                   |

The CLI also has `--quiet` and `--help`. `runDummyCli` never rejects: a failed seed sets
`process.exitCode`, which stops a CI step.

## Upgrading to 2.0

**Run the seed once with `--force`.** A database seeded with 1.x has no records of what the seed
wrote, so every document counts as somebody else's and is kept. The forced run takes them over and
overwrites edits made to seeded documents, once:

```sh
yarn seed --force
```

It also overwrites a global that `keepIfSet` used to protect.

On Payload 4, `--force` stops at an upload whose stored file is missing. Restore the file or delete
the document, then run again. With local storage, it also
[renames every uploaded file](./docs/limitations.md#known-gaps).

A seed is now always a list. These parts of the API are gone:

| 1.x                                   | 2.0                                                                                 |
| ------------------------------------- | ----------------------------------------------------------------------------------- |
| `run: async (ctx) => { ... }`         | `entries: () => [...]`                                                              |
| `ctx.doc`, `ctx.upload`, `ctx.global` | The imported `doc`, `upload` and `global`, as items of the list                     |
| `ctx.payload`                         | The arguments of a [`call`](#your-own-code)                                         |
| `ctx.ref`, `dummyRef`                 | `ref`                                                                               |
| `ctx.polyRef`, `dummyPolyRef`         | `polyRef`                                                                           |
| `ctx.localized`, `dummyLocalized`     | `localized`                                                                         |
| The `locales` option                  | `localized`                                                                         |
| `dependsOn`                           | The order of the `seeds` array                                                      |
| `keepIfSet`                           | Remove it, edited documents are kept. For one the seed only creates: `keepIfExists` |
| `createDummyConsoleReporter`          | `runDummyCli`, or [your own reporter](./docs/integration.md#reporters)              |
| `DummyContext`, `DummyGlobalOptions`  | Not needed, helpers take no context                                                 |

The behavior changed too:

| Change                                                    | What to do                                           |
| --------------------------------------------------------- | ---------------------------------------------------- |
| A document saved since the last run is kept               | Pass `--force` in the script if the seed should win  |
| An unchanged document is not written, so no hooks run     | Pass `--force` where hooks have to run every time    |
| A missing `payload-kv` table fails the run                | Create and run the app's migrations                  |
| `--fresh` writes every declared document and global       | Remove workarounds for kept globals pointing nowhere |
| `updated` counts less, `unchanged` is new, so are actions | Adjust code that reads tallies or reporter events    |
| `DummyRef.key` may be an object                           | Adjust code that reads it as a string                |

## Documentation

- [Concepts](./docs/concepts.md): what the seed owns, natural keys, references and the replay.
- [Integration](./docs/integration.md): the script, reset order, tests, reporters and hooks.
- [Recipes](./docs/recipes.md): circular references, Lexical, uploads, locales, `--plan`.
- [Limitations](./docs/limitations.md): what this does not do, and what to do instead.
- [Standards](./docs/standards.md): the rules for code in this package.

## License

Apache-2.0
