# example-v3

One Payload CMS app mounting every package in this repo except the Lettermint
adapter, which has no seam with the others and no frontend surface.

Each package still installs on its own. This app exists to show what happens
when a site takes several of them: where they touch, and what stays separate.

| Package                                   | Where it shows up                                                                                   |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [`montage`](../../packages/montage)       | `src/blocks/*`, the block tree rendered by the one route                                            |
| [`viewfinder`](../../packages/viewfinder) | `markBlock()` on each block's root via `src/blocks/mark.ts`, one `<ViewfinderBridge>` in the layout |
| [`wayfinder`](../../packages/wayfinder)   | every URL on the site, plus the links inside blocks and rich text                                   |
| [`mcpx`](../../packages/mcpx)             | `POST /api/mcpx`, and the **MCP** group in the admin panel                                          |
| [`colophon`](../../packages/colophon)     | `colophonPlugin()` in `src/payload.config.ts`, the build group under the admin navigation           |
| [`hatchet`](../../packages/hatchet)       | `src/jobs/*` and `src/worker.ts`, opt-in through `HATCHET_CLIENT_TOKEN`                             |

## Setup

```bash
cp .env.example .env
yarn install
yarn workspace @internal/example-v3 generate:importmap
yarn workspace @internal/example-v3 seed
yarn workspace @internal/example-v3 dev
```

`generate:importmap` is required: three packages contribute admin components
(viewfinder's form bridge, wayfinder's link-label plugin, mcpx's OAuth consent view),
and Payload resolves those through the generated import map. Re-run it whenever
the set of plugins that contribute components changes.

`seed` fills a fresh database and prints the sign-in it created
(`editor@example.com` / `password`).

Changing the content model means `yarn generate:types` too, and then `yarn fix`:
Payload writes `src/payload-types.ts` with its own formatting, which is not this
repo's.

| Variable                    | Required | Purpose                                                                             |
| --------------------------- | -------- | ----------------------------------------------------------------------------------- |
| `PAYLOAD_SECRET`            | yes      | Signs JWTs and derives Payload API keys. Rotating it orphans keys.                  |
| `DATABASE_URI`              | no       | SQLite file. Defaults to `file:./.data/example.db`.                                 |
| `PAYLOAD_URL`               | no       | Base URL of this app. Defaults to `http://localhost:3000`.                          |
| `HATCHET_CLIENT_TOKEN`      | no       | Runs jobs through Hatchet. See [Running jobs on Hatchet](#running-jobs-on-hatchet). |
| `HATCHET_IN_PROCESS_WORKER` | no       | `true` runs the Hatchet worker inside the Next.js server.                           |

`PAYLOAD_URL` does double duty: its origin is the `adminOrigin` the viewfinder
bridge trusts, and it is the base URL mcpx uses for OAuth and upload
links. Set it if you serve the admin from anywhere else.

## What the seed leaves you

| URL                        | Serves                                                |
| -------------------------- | ----------------------------------------------------- |
| `/`                        | the `pages` document whose slug is `/`                |
| `/about/team`              | a page two levels deep, via the wildcard pattern      |
| `/topic/journal`           | a `sections` document                                 |
| `/journal/hello-world`     | an `articles` document, addressed through its section |
| `/de`, `/de/thema/journal` | the same documents in German                          |
| `/sitemap.xml`             | every published document, in both locales             |

There is one route file, `src/app/(app)/[[...segments]]/page.tsx`, and it names
no collection and no URL shape. `src/app/(app)/sitemap.ts` names three, because
a sitemap has to enumerate what a catch-all can afford to discover.

## Things to try

**Move a URL without touching code.** Open **Settings → Collections Mapping**
and change the `articles` row to `/writing/:section/:slug`. The article moves,
and the call-to-action on `/about/team` moves with it, because links resolve
through the same mapping the route matched.

The pattern is localized, so that edit moves the English URL only:
`/de/journal/hello-world` keeps working and `/de/writing/hello-world` does not
exist. Switch the admin panel to German and edit the row again to move both.
One pattern per locale is the point of a localized mapping — it is what lets
the German article live at `/thema/…` rather than at a translated slug under an
English path.

**Watch a block collapse.** `recent-posts-module` declares a resolver, and
`canRender` reads its result. Delete every `posts` document and the module
disappears; delete the hero next to it and the whole `section-wrapper`
disappears, because it filters its children through `renderer.canRender` before
rendering.

**Address a block from live preview.** Open a page and switch to the Live
Preview tab. Hover a block in the preview: it is outlined, with its slug in the
corner. Click it: the matching row in the `layout` field expands, scrolls into
view and flashes. Going the other way, hover a block row in the form and that
block is outlined in the preview. It works on the `callout` inside the rich text
too, at whatever depth it sits.

**Write over MCP.** Enable the API key on your user (**Users**, **Enable API
Key**) and copy it, then:

```bash
claude mcp add --transport http payload http://localhost:3000/api/mcpx \
  --header "Authorization: users API-Key <key>"
```

The first call creates a connection with the `read` scope. Raise it to `write`
under **MCP → MCP Connections**. A client that supports OAuth can skip the key
and approve itself in the admin panel.

`describeSchema` on `pages` stops at `/layout` and names the block slugs;
`/layout/section-wrapper/modules/hero-module` descends into one. `createDocument`
leaves a draft, which 404s on the site, and `publishDocument` makes it routable
at whatever URL the mapping says it lives at. The config opts several collections into
`deleteDocument`, which moves to the trash for a connection with the `delete` scope.

## Running jobs on Hatchet

Opt-in. The app defines two jobs: Payload's own `schedulePublish` on `pages` and
`articles`, and the `article-published` workflow in `src/jobs/`, which an
`afterChange` hook on `articles` queues whenever a document gets published.
The hatchet plugin is always mounted, so the schema does not change, but without
`HATCHET_CLIENT_TOKEN` it is disabled and Payload's `autoRun` executes both
every minute.

To run them through Hatchet instead, start Hatchet Lite and create a token for
its default tenant:

```bash
docker compose up -d
docker compose exec -T hatchet-lite /hatchet-admin token create \
  --config /config --tenant-id 707d0855-80ab-4e1f-a156-f1c4546cbf52
```

Put the token into `.env` with the other two Hatchet variables from
`.env.example`, then run the worker next to `dev`:

```bash
yarn workspace @internal/example-v3 worker
```

Or set `HATCHET_IN_PROCESS_WORKER=true` as well, and `src/instrumentation.ts`
starts the same worker inside the Next.js server, under both `dev` and `start`.
Use one or the other: SQLite allows a single writer, so two workers contend for
it. On SIGTERM or SIGINT a running job finishes before the process exits, for at
most 30 seconds. Both entrypoints are one call into the package:
`runHatchetWorker` in `src/worker.ts` and `registerHatchetWorker` in
`src/instrumentation.ts`. The `dev` and `start` scripts set the environment the
in-process worker needs, and `next.config.mjs` keeps the Hatchet SDK out of the
bundle. The package README's "Running the worker" section explains both.

The dashboard is at http://localhost:8888 (`admin@example.com` /
`Admin123!!`).

**Schedule a publish.** Open an article or page, choose **Schedule Publish**
next to the publish button and pick a time a minute out. The job becomes a
scheduled run in Hatchet and the worker publishes the document when it fires.

**Publish an article.** The worker log, or the `dev` log with the in-process
worker, shows `article-published` run its two tasks and print the article's
URL. The job is queued inside the publish transaction, so a publish that fails
never reaches Hatchet.

Finished jobs stay visible under **System → Payload Jobs** in the admin, with
their Hatchet run id when the plugin is enabled.

## The two seams

Neither package knows about the other. Both seams are thin, and either side can
live without them.

**montage → viewfinder.** Each block spreads viewfinder's `markBlock()` onto its
own root element, through the `mark` helper in `src/blocks/mark.ts`. Because
montage dispatches every block through the same registry entry, marking the
component covers every route into it — nested modules and richtext-embedded
blocks included. The helper emits nothing outside preview, so the tree served to
visitors is the same tree, and it imports from the package root rather than
`/client`, so the blocks stay server components. `RichTextModule` is the one
block that renders no element of its own and owns a `<div>` for the address.
`packages/viewfinder/docs/integration.md` covers the same wiring without montage.

**wayfinder → montage.** The route calls `initWayfinder` once, which parks a
wayfinder router on the render context with the mappings, the locale and the
href formatter already bound into it. `src/components/AppLink.tsx` reads it
back with `wayfinderFrom(ctx)` and is the only file that does. A page with
dozens of links reads the mapping global once per request rather than once per
link, and no block component imports wayfinder at all.

Binding is what makes that safe rather than merely tidy. Resolving a link
builds an href internally, so a caller handed the mappings but not the href
formatter produces links that quietly leave the locale — or leave preview — on
the first click. There is no way to hand a block half of it.

Every link the site renders goes through that one component, including the ones
typed into rich text — `router.linkNode` unwraps a Lexical node into the same
link data and hands off to the same resolution, so the two cannot disagree.
`src/wayfinder.ts` holds the one description of what a router here is made of,
memoised per request, which is what the sitemap and the preview route build
theirs from.

## Decisions worth knowing about

**Live preview is server-side.** `livePreview.url` points at
`src/app/(app)/preview/route.ts`, which enables Next's draft mode behind the
Payload session the admin already holds and hands off to the real route.
Client-side live preview would give the page a freshly deserialised document,
and montage keys resolver results by object identity, so nothing resolved would
survive the round trip.

That route also computes where to send the browser from the mapping rather than
taking a path as a parameter, so preview follows the pattern an editor authored
instead of a second copy of it written into the collection config. It refuses
to redirect anywhere that is not a same-origin path: the target is built from a
slug an editor can type, and a slug beginning `//` would otherwise compile into
a URL pointing off the site.

**The locale prefix lives in `formatHref`, not in the patterns.** The German
mapping rows carry translated segments (`/thema/:slug`), not a `/de` prefix.
`src/locales.ts` strips the prefix off the incoming path and puts it back on
every path the site emits. Authoring `/de/*slug` as a pattern would work for
every URL but one: a wildcard cannot match an empty rest, so the German home
page would be unreachable.

The two halves are inverses, and `src/locales.spec.ts` is what keeps them so.
The root is the case that breaks first: a prefix concatenated onto `/` builds
`/de/`, and nothing normalises trailing slashes, so that URL matches no pattern
at all.

`formatHref` reaches every path the site emits because it is bound into the
router once, in `src/wayfinder.ts`, rather than passed to each call. That file
is the only description of what a router here is made of, so nothing can build
one with the mappings and without the formatter.

**`payload.config.ts` never imports React.** Every plugin comes from an
entrypoint that is free of it. Block components in turn never import Next:
`Link` reaches them through the render context in `src/montage.ts`, injected
once by the route.

**Metadata and the sitemap come from the same mapping the route matched.**
`generateMetadata` emits the canonical URL and an `hreflang` alternate per
locale, and `src/app/(app)/sitemap.ts` enumerates every published document in
both. Both build their URLs by asking the mapping, so moving a pattern in the
admin panel moves the canonical tag and the sitemap entry with it. The sitemap
is the one caller that has to know which collections keep versions: `sections`
has none, so filtering it on `_status` would query a column that does not
exist.

**Localization is on the document, not on block chrome.** `pages.title`,
`posts.content` and `rich-text-module.content` are localized; a hero's title is
not. Localizing a required field inside a shared blocks array means every
locale has to fill it before the document will save, which is a real choice a
site makes rather than a default worth demonstrating.
