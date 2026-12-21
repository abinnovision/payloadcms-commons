# @abinnovision/payloadcms-quickfilters

Quick filter buttons above the list view of a [Payload CMS](https://payloadcms.com/) collection.

Filters are declared on the collection as plain Payload `Where` queries, or as functions that
build one per request. A click sets the list's filter, the active button is highlighted, and the
state lives in the URL like any other filter. The bar is built from Payload's own admin
components, so it follows the admin's look.

> [!NOTE]
> For Payload 4 only. Releases stay on `0.x` until Payload 4 is stable, and a minor version may
> include breaking changes.

## Install

```sh
yarn add @abinnovision/payloadcms-quickfilters
```

Peers: `payload`, `@payloadcms/ui` and `@payloadcms/translations` at `>=4.0.0-beta.7 <5`, and
`react ^19`.

## Setup

```ts
// payload.config.ts
import { quickFiltersPlugin } from "@abinnovision/payloadcms-quickfilters";
import { buildConfig } from "payload";

export default buildConfig({
  // ...
  plugins: [quickFiltersPlugin()],
});
```

```ts
// collections/posts.ts
import type { CollectionConfig } from "payload";

export const posts: CollectionConfig = {
  slug: "posts",
  // ...
  custom: {
    quickFilters: [
      {
        key: "drafts",
        label: "Drafts",
        where: { _status: { equals: "draft" } },
        default: true,
      },
      {
        key: "problem",
        label: { en: "Problem", de: "Problem" },
        where: {
          or: [
            { status: { equals: "exception" } },
            { error: { exists: true } },
          ],
        },
      },
      {
        key: "mine",
        label: ({ t }) => t("posts:mine"),
        where: ({ user }) => ({ owner: { equals: user?.id } }),
      },
    ],
  },
};
```

Then run `payload generate:importmap`, which picks up the bar component. Collections without
`custom.quickFilters` are left alone. Filters do nothing without the plugin call.

## Quick filters

| Field     | Type                                       | Notes                                                                   |
| --------- | ------------------------------------------ | ----------------------------------------------------------------------- |
| `key`     | `string`                                   | Unique per collection. Used for deep links and `default`.               |
| `label`   | Payload's `StaticLabel` or `LabelFunction` | A string, a record per language, or a function receiving `{ i18n, t }`. |
| `where`   | `Where` or a function returning one        | The function may be async.                                              |
| `default` | `boolean`                                  | At most one per collection.                                             |
| `hidden`  | `boolean` or a function returning one      | Leaves the button out. See [Hidden filters](#hidden-filters).           |

The plugin validates this when the config loads and throws with the collection's slug for an
empty or duplicate key, a missing label, or two defaults.

## Dynamic filters

A `where` function receives `{ payload, user, locale, i18n, collectionSlug }`, the list slot's
server props, and runs on the server for every list render. A function that throws is logged
through `payload.logger` and its button is left out; the list itself still renders.

Relative dates have to be rounded to a stable boundary. The active button is found by comparing
the filter with the list's current `where`, so a value that changes every second never matches
again after a reload. Round to the start of the day:

```ts
{
  key: "recent",
  label: "Last 7 days",
  where: () => {
    const since = new Date();
    since.setHours(0, 0, 0, 0);
    since.setDate(since.getDate() - 6);

    return { createdAt: { greater_than_equal: since.toISOString() } };
  },
}
```

## Hidden filters

`hidden` leaves a button out, for example for users without a role. A function receives the same
arguments as a `where` function, may be async, and runs first, so a hidden filter's `where` is
never built. A function that throws is logged and the button is left out.

```ts
{
  key: "review",
  label: "In review",
  hidden: ({ user }) => !user?.roles?.includes("editor"),
  where: { _status: { equals: "review" } },
}
```

A hidden filter is treated like a missing one: its deep link is dropped, and if it is the default,
that user gets no default. This only hides the button. The same `where` still works from the URL,
so restrict the data itself through the collection's `access`.

## Deep links

`/admin/collections/posts?quickFilter=problem` opens the list with that filter applied. The
parameter is removed from the URL once the filter is set.

- It wins over a `where` already in the URL.
- An unknown key is dropped, and the list falls back to the default filter if it is unfiltered.
- It is ignored inside list drawers, such as the relationship picker.
- It is read when the list opens. A link to the same list from inside that list is not applied.

## Default filter

The default is applied when the list opens without a filter, outside drawers. While a default
exists the "All" button is hidden, because the default takes its place. Clearing the filters and
reloading the page applies the default again, since the URL is unfiltered once more.

The list renders once unfiltered and then again with the default applied.

## Translations

The plugin adds English and German texts for the "All" button (`quickFilters:all`) and the
group label (`quickFilters:label`). Override them or add a language through `i18n`; your
translations win.

```ts
buildConfig({
  i18n: {
    translations: {
      en: { quickFilters: { all: "Everything" } },
    },
  },
});
```

## Filter builder

After a quick filter is applied on load, Payload's filter builder would stay open. The bar closes
it by clicking Payload's Filters toggle, found through its class name. This is a shortcut tied to
the admin's markup: if a Payload update renames the class, the builder stays open and nothing
else breaks.

## Entrypoints

The `./rsc` and `./client` subpaths hold the components the import map resolves. They are not
part of the public API.
