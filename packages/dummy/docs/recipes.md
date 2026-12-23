# Recipes

## Two collections that reference each other

An author has a featured book, and every book has an author. The reference that points forward is
written on the [replay pass](./concepts.md#the-replay-pass):

```ts
defineDummySeed({
  id: "authors",
  run: async (ctx) => {
    await ctx.doc("authors", {
      name: "Ada",
      featuredBook: ctx.ref("books", "Notes"),
    });
  },
});

defineDummySeed({
  id: "books",
  dependsOn: ["authors"],
  run: async (ctx) => {
    await ctx.doc("books", {
      title: "Notes",
      author: ctx.ref("authors", "Ada"),
    });
  },
});
```

`authors` is written first without `featuredBook`, and the replay completes it. `dependsOn` in one
direction decides which of the two is replayed. Without it, declaration order does.

## Circular required references

A header links to pages and every page requires the header. A required field cannot wait for the
replay, so write a placeholder first and the full document once its targets exist:

```ts
defineDummySeed({
  id: "header-placeholder",
  run: async (ctx) => {
    await ctx.doc(
      "headers",
      { name: "main", links: [] },
      { keepIfExists: true },
    );
  },
});

defineDummySeed({
  id: "pages",
  dependsOn: ["header-placeholder"],
  run: async (ctx) => {
    await ctx.doc("pages", {
      slug: "/",
      title: "Home",
      header: ctx.ref("headers", "main"),
    });
  },
});

defineDummySeed({
  id: "header",
  dependsOn: ["pages"],
  run: async (ctx) => {
    await ctx.doc("headers", {
      name: "main",
      links: [{ page: ctx.ref("pages", "/") }],
    });
  },
});
```

`keepIfExists` creates the placeholder on the first run and skips it on later ones, so a second run
does not empty the header the last unit wrote.

## A reference inside a blocks field

A reference works in a block as it does anywhere else. A link field stores
`{ relationTo, value }`, so it takes `polyRef`:

```ts
await ctx.doc("pages", {
  slug: "/about/team",
  title: "The team",
  layout: [
    {
      blockType: "section-wrapper",
      modules: [
        {
          blockType: "call-to-action-module",
          heading: "Read the journal",
          link: {
            type: "reference",
            label: "Hello world",
            reference: ctx.polyRef("articles", "hello-world"),
          },
        },
      ],
    },
  ],
});
```

If that reference points forward, the first write leaves out the enclosing block and the replay adds
it. The rest of `layout` is written at once.

## A reference inside a Lexical state

The `./lexical` entrypoint builds an editor state without spelling out `version`, `format` or
`indent` on every node:

```ts
import * as rt from "@abinnovision/payloadcms-dummy/lexical";

await ctx.doc("pages", {
  slug: "/intro",
  content: rt.richText(
    rt.h("h2", "Getting started"),
    "A string is a plain paragraph.",
    rt.p(
      "Read ",
      rt.link(ctx.ref("articles", "hello-world"), "this one"),
      " or ",
      rt.text("skip it", "bold"),
      ".",
    ),
    rt.list("bullet", "First", [
      "Second with ",
      rt.link("https://example.com", "a link"),
    ]),
    rt.upload(ctx.ref("media", "hero.png")),
    rt.block("cta", { label: "Sign up", page: ctx.ref("pages", "/signup") }),
  ),
});
```

`link` and `upload` take either `ctx.ref` or `ctx.polyRef` and store the shape the node needs. A
string passed to `link` is a custom URL.

`br()` and `tab()` are the line break and tab nodes. `align("center", rt.h("h1", "Title"))` sets
the alignment on any element node.

A link feature with its own fields gets its own builder, with the same signature as `link`:

```ts
import { dummyPolyRef } from "@abinnovision/payloadcms-dummy";

const buttonLink = rt.createLink((to) => ({
  ...(typeof to === "string"
    ? { linkType: "custom", url: to }
    : { linkType: "internal", doc: dummyPolyRef(to) }),
  newTab: false,
  appearance: "button",
}));
```

Builders also accept a plain node object as content, for a quote, a horizontal rule or a custom
node. The result of `richText` needs no cast to the generated field type.

If any reference in the state points forward, the whole field waits for the replay.

## Uploads from a directory

```ts
import { readdirSync } from "node:fs";
import path from "node:path";

const ASSETS = path.resolve(import.meta.dirname, "assets");

defineDummySeed({
  id: "media",
  run: async (ctx) => {
    for (const name of readdirSync(ASSETS)) {
      await ctx.upload("media", path.join(ASSETS, name), { alt: name });
    }
  },
});
```

The basename is the natural key, so another unit refers to the upload with
`ctx.ref("media", "hero.png")`. A changed file is sent again to the same document, and a changed
`alt` updates the metadata only.

On Payload 4, and where a hook renames files, give the collection
[a key of its own](./limitations.md#known-gaps).

`import.meta.dirname` makes `yarn seed` work from any directory, which `process.cwd()` does not.

## A document or global an editor is allowed to own

```ts
await ctx.global(
  "site-settings",
  { title: "Example" },
  { keepIfSet: "tagline" },
);
```

An edited global is [already kept](./concepts.md#what-the-seed-owns). With `keepIfSet`, the seed
stops writing it once `tagline` has a value, also under `--force`. Only `--fresh` ignores that.

`ctx.doc` takes the same option. A document that does not exist yet is always written.

## A localized site

Pick each localized value with `t`:

```ts
import { dummyLocalized } from "@abinnovision/payloadcms-dummy";

await ctx.doc(
  "pages",
  dummyLocalized((t) => ({
    slug: "/",
    title: t({ en: "Home", de: "Startseite" }),
    layout: [
      { blockType: "callout", body: t({ en: "Welcome", de: "Willkommen" }) },
    ],
  })),
);
```

The builder runs once per configured locale, and the default locale is written first. `t` falls back
to the default locale's value, so name only the ones that differ. `ctx.localized` is the same
function, and `ctx.global` accepts the result too. The write is refused if the Payload config has
localization disabled, or if `locales` is passed as well.

Or name the overrides directly:

```ts
await ctx.doc(
  "pages",
  { slug: "/", title: "Home" },
  { locales: { de: { title: "Startseite" } } },
);
```

For an array whose rows have a localized field, give both locales the same rows in the same order.
The writer [matches them by position](./concepts.md#localized-writes-and-shared-rows):

```ts
await ctx.global(
  "collections-mapping",
  {
    collections: [
      { collectionName: "pages", path: "/*slug" },
      { collectionName: "sections", path: "/topic/:slug" },
    ],
  },
  {
    locales: {
      de: {
        collections: [
          { collectionName: "pages", path: "/*slug" },
          { collectionName: "sections", path: "/thema/:slug" },
        ],
      },
    },
  },
);
```

## A key made of several fields

A chapter number is only unique within its book:

```ts
await runDummySeeds({
  payload,
  seeds,
  naturalKeys: { chapters: ["book", "number"] },
});
```

A reference then names a value per field, and a part can itself be a reference. TypeScript checks
the fields once the keys are [registered](../README.md#typed-keys):

```ts
defineDummySeed({
  id: "chapters",
  dependsOn: ["books"],
  run: async (ctx) => {
    await ctx.doc("chapters", {
      book: ctx.ref("books", "Notes"),
      number: 1,
      title: "Beginnings",
    });
    await ctx.doc("authors", {
      name: "Ada",
      favouriteChapter: ctx.ref("chapters", {
        book: ctx.ref("books", "Notes"),
        number: 1,
      }),
    });
  },
});
```

The target of a reference inside a key has to exist already, hence the `dependsOn`. The data has to
carry every key field, with `null` for an empty one. An upload takes one field only.

## Relative dates

A date computed from the current time changes on every run, so the document is written every time.
Counted from the start of the day, it changes once a day:

```ts
const today = new Date();
today.setUTCHours(0, 0, 0, 0);

const daysFromToday = (days: number): string =>
  new Date(today.getTime() + days * 86_400_000).toISOString();

await ctx.doc("posts", {
  title: "Next week",
  publishedAt: daysFromToday(7),
});
```

## A unit as entries

```ts
const tags = ["news", "guides", "releases"];

defineDummySeed({
  id: "tags",
  entries: (d) => tags.map((name) => d.doc("tags", { name })),
});
```

`--plan` can preview a unit with `entries`. Use `run` where a unit needs an id back, reads with
`ctx.id` or `ctx.lookup`, or calls `ctx.payload`.

## Checking a change with `--plan`

```sh
yarn seed --plan
```

It writes nothing. It prints a line for each document a run would create, write, keep or delete, a
line for each undeclared one, and a tally with the number of unchanged ones. Add `--force` or
`--prune` to see what those would do.

`run` units are not executed. A warning names them, and undeclared documents are then not reported.
A reference that only a `run` unit could satisfy is a warning too.

Validation errors, hooks and mismatched locale rows show only in a real run.

## A seed set that differs per environment

```ts
const base = [usersSeed, sectionsSeed, articlesSeed];

export const seeds =
  process.env.SEED_DEMO === "1" ? [...base, ...demoSeeds] : base;
```

Do not use `--prune` with a smaller set than the database was seeded with. It deletes the documents
of the units left out.
