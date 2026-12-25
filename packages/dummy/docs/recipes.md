# Recipes

## Two collections that reference each other

An author has a featured book, and every book has an author. The reference that points forward is
written on the [replay pass](./concepts.md#the-replay-pass):

```ts
defineDummySeed({
  id: "authors",
  entries: () => [
    doc("authors", { name: "Ada", featuredBook: ref("books", "Notes") }),
  ],
});

defineDummySeed({
  id: "books",
  entries: () => [
    doc("books", { title: "Notes", author: ref("authors", "Ada") }),
  ],
});
```

`authors` is written first without `featuredBook`, and the replay completes it. The order of the
seeds decides which of the two is replayed.

## Circular required references

A header links to pages and every page requires the header. A required field cannot wait for the
replay, so write a placeholder first and the full document once its targets exist:

```ts
defineDummySeed({
  id: "pages",
  entries: () => [
    doc("headers", { name: "main", links: [] }, { keepIfExists: true }),
    doc("pages", { slug: "/", title: "Home", header: ref("headers", "main") }),
    doc("headers", { name: "main", links: [{ page: ref("pages", "/") }] }),
  ],
});
```

`keepIfExists` creates the placeholder on the first run and skips it on later ones, so a second run
does not empty the header the last entry wrote.

## A reference inside a blocks field

A reference works in a block as it does anywhere else. A link field stores
`{ relationTo, value }`, so it takes `polyRef`:

```ts
doc("pages", {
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
            reference: polyRef("articles", "hello-world"),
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
import { doc, ref } from "@abinnovision/payloadcms-dummy";
import * as rt from "@abinnovision/payloadcms-dummy/lexical";

doc("pages", {
  slug: "/intro",
  content: rt.richText(
    rt.h("h2", "Getting started"),
    "A string is a plain paragraph.",
    rt.p(
      "Read ",
      rt.link(ref("articles", "hello-world"), "this one"),
      " or ",
      rt.text("skip it", "bold"),
      ".",
    ),
    rt.list("bullet", "First", [
      "Second with ",
      rt.link("https://example.com", "a link"),
    ]),
    rt.upload(ref("media", "hero.png")),
    rt.block("cta", { label: "Sign up", page: ref("pages", "/signup") }),
  ),
});
```

`link` and `upload` take either `ref` or `polyRef` and store the shape the node needs. A
string passed to `link` is a custom URL.

`br()` and `tab()` are the line break and tab nodes. `align("center", rt.h("h1", "Title"))` sets
the alignment on any element node.

A link feature with its own fields gets its own builder, with the same signature as `link`:

```ts
import { polyRef } from "@abinnovision/payloadcms-dummy";

const buttonLink = rt.createLink((to) => ({
  ...(typeof to === "string"
    ? { linkType: "custom", url: to }
    : { linkType: "internal", doc: polyRef(to) }),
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
  entries: () =>
    readdirSync(ASSETS).map((name) =>
      upload("media", path.join(ASSETS, name), { alt: name }),
    ),
});
```

The basename is the natural key, so another entry refers to the upload with
`ref("media", "hero.png")`. A changed file is sent again to the same document, and a changed
`alt` updates the metadata only.

On Payload 4, and where a hook renames files, give the collection
[a key of its own](./limitations.md#known-gaps).

`import.meta.dirname` makes `yarn seed` work from any directory, which `process.cwd()` does not.

## A generated file

`upload` also takes a file from memory, with its name, bytes and type:

```ts
upload("documents", {
  name: "quote.eml",
  data: Buffer.from("Subject: Quote\n\nPlease find our quote attached."),
  mimetype: "message/rfc822",
});
```

The name is the natural key, as the basename of a path is. It must not contain a
folder, or characters that Payload strips from file names, such as `:` and `?`. The file is sent
again when its bytes change. A changed `mimetype` alone is not.

## A document the seed only creates

```ts
doc("pages", { slug: "/", title: "Home" }, { keepIfExists: true });
```

An edited document is [already kept](./concepts.md#what-the-seed-owns). With `keepIfExists`, the
seed never writes it again, also not when its data changed or under `--force`.

## A localized site

Pick each localized value with `t`:

```ts
doc(
  "pages",
  localized((t) => ({
    slug: "/",
    title: t({ en: "Home", de: "Startseite" }),
    layout: [
      { blockType: "callout", body: t({ en: "Welcome", de: "Willkommen" }) },
    ],
  })),
);
```

The builder runs once per configured locale, and the default locale is written first. `t` falls back
to the default locale's value, so name only the ones that differ. The run is refused if the Payload
config has localization disabled.

Do not add or leave out array rows per locale. The writer
[matches them by position](./concepts.md#localized-writes-and-shared-rows). `t` takes any value, so
a whole array can come from it where the field itself is localized.

## Code that creates documents itself

A function of the app that writes documents goes into a `call`. Check first whether an earlier run
has done the work:

```ts
defineDummySeed({
  id: "invoices",
  entries: () => [
    doc("customers", { email: "ada@example.com" }),
    call("issue the first invoice", async ({ payload, id }) => {
      const customer = await id("customers", "ada@example.com");
      const { totalDocs } = await payload.count({
        collection: "invoices",
        where: { customer: { equals: customer } },
        overrideAccess: true,
      });

      if (totalDocs === 0) {
        await issueInvoice(payload, { customer });
      }
    }),
  ],
});
```

What a call creates belongs to the app, so `--prune` and the reports leave it out. Later entries can
still reference it by its natural key.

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
  entries: () => [
    doc("chapters", {
      book: ref("books", "Notes"),
      number: 1,
      title: "Beginnings",
    }),
    doc("authors", {
      name: "Ada",
      favouriteChapter: ref("chapters", {
        book: ref("books", "Notes"),
        number: 1,
      }),
    }),
  ],
});
```

The target of a reference inside a key has to be written by an earlier entry. The data has to
carry every key field, with `null` for an empty one. An upload takes one field only.

## Writing as a user

A hook that takes the author from `req.user` finds nobody there, because a seed runs as the system.
Name the account in the options, and add what else the hook reads from the request to `context`:

```ts
defineDummySeed({
  id: "comments",
  entries: () => [
    doc("users", { email: "ada@example.com", password: "test" }),
    doc(
      "comments",
      { slug: "first", text: "Looks good." },
      { user: ref("users", "ada@example.com"), context: { source: "import" } },
    ),
  ],
});
```

The account has to exist by then: an entry that writes it comes first. A plan runs no hooks, so it
warns about an account that a hook would create. `user` does not turn on access control, so the
write succeeds also where the account may not make it.

Changing only `user` or `context` does not write the document again. To change the author of an
existing one, delete the document permanently and run the seed again. `--force` writes it as the new
user too, unless the entry has `keepIfExists`, but also overwrites every other edited document of
the seeds it runs.

## A collection without an obvious key

A field that a hook derives works as the key, such as a summary taken from the text. Declare it as
the hook stores it, to the character:

```ts
await runDummySeeds({
  payload,
  seeds,
  naturalKeys: { notes: "summary" },
});

doc(
  "notes",
  { summary: "Call the printer back.", body: "Call the printer back." },
  { keepIfExists: true },
);
```

If the hook stores something else, only the seed's record finds the document again, and a database
without that record gets a second one.

The value has to be unique in the whole collection, not only in the seed. An entry whose key
matches a document somebody else created takes it for its own. `keepIfExists` protects that document
from `--force`, but the entry is then never created.

If no field fits, add an indexed text field for the key.

## Changing what a hook created

A hook that creates documents, such as the tasks of a new project, needs no `call` to adjust one of
them. Name it by its key after the entry that triggers the hook:

```ts
await runDummySeeds({
  payload,
  seeds,
  naturalKeys: { tasks: ["project", "type"] },
});

// A hook creates the project's tasks.
doc("projects", { name: "Apollo" });
doc("tasks", {
  project: ref("projects", "Apollo"),
  type: "review",
  state: "skipped",
});
```

Fields the entry does not name keep the hook's value. From then on the seed owns the document, and
`--prune` deletes it once the entry is gone.

- Only a document created in the same run is taken over. One from before is kept until you run
  the seed with `--force`.
- If no document has the key, the entry creates one. A plan reports it as created, because it runs no
  hooks.

## Relative dates

A date computed from the current time changes on every run, so the document is written every time.
Counted from the start of the day, it changes once a day:

```ts
const today = new Date();
today.setUTCHours(0, 0, 0, 0);

const daysFromToday = (days: number): string =>
  new Date(today.getTime() + days * 86_400_000).toISOString();

doc("posts", {
  title: "Next week",
  publishedAt: daysFromToday(7),
});
```

## Checking a change with `--plan`

```sh
yarn seed --plan
```

It writes nothing. It prints a line for each document a run would create, write, keep or delete, a
line for each undeclared one, and a tally with the number of unchanged ones. Add `--force` or
`--prune` to see what those would do.

A `call` is named but not run, and no hook runs. A reference that is still open is therefore a
warning, because either may write its target. If neither does, as with a mistyped key, the plan still
exits with 0 and the run fails. While a reference is open, the tally and the documents `--prune`
would delete are provisional: a target that a hook writes later costs the run one more update, and a
run that fails on a reference deletes nothing.

A document reported as undeclared may still be named by a call's `id`, and the run then keeps it.

Validation errors, hooks and mismatched locale rows show only in a real run.

## A seed set that differs per environment

```ts
const base = [usersSeed, sectionsSeed, articlesSeed];

export const seeds =
  process.env.SEED_DEMO === "1" ? [...base, ...demoSeeds] : base;
```

Do not use `--prune` with a smaller set than the database was seeded with. It deletes the documents
of the seeds left out.
