# Concepts

The plugin gives an MCP client a fixed set of tools over a Payload content model. The client does
not receive the schema up front. It asks `describeSchema` for one node at a time, reads and
queries documents, and writes with RFC 6902 JSON Patch operations that the plugin resolves against
the config and the stored document. Adding a collection adds a slug to an enum; the tool list stays
the same.

## Tools

| Tool                | Arguments                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `listCapabilities`  | none                                                                                                                                  |
| `describeSchema`    | `collection` or `global`, `paths?`, `expand?`                                                                                         |
| `findDocuments`     | `collection`, `where?`, `sort?`, `limit?`, `page?`, `depth?`, `select?`, `locale?`, `draft?`                                          |
| `getDocument`       | `collection` + `id` or `global`, `path?`, `depth?`, `locale?`, `draft?`, `outline?`, `versionId?`, `diffFrom?`, `download?`, `image?` |
| `findVersions`      | `collection` + `id` or `global`, `limit?`, `page?`, `status?`, `locale?`                                                              |
| `patchDocument`     | `collection` + `id` or `global`, `locale`, `patches`, `expectedUpdatedAt?`, `file?`                                                   |
| `createDocument`    | `collection`, `locale`, `data`, `file?`                                                                                               |
| `duplicateDocument` | `collection`, `id`                                                                                                                    |
| `validateDocument`  | `collection` + `id` or `global`, `locale?`                                                                                            |
| `publishDocument`   | `collection` + `id` or `global`, `locale?`, `expectedUpdatedAt?`                                                                      |
| `deleteDocument`    | `collection`, `id`, `expectedUpdatedAt?`                                                                                              |
| `proposeChanges`    | `title`, `operations`, `rationale?`, `source?`, `dryRun?`                                                                             |

`locale` is only present when the config has localization. `depth` defaults to 0 and is capped
by `limits.maxDepth`; `limit` defaults to 10 and is capped by `limits.maxLimit`. `draft` defaults
to `true`, so reads return the latest draft.

`listCapabilities` is registered for every connection, whatever its scopes. It returns the
collections and globals the connection may read or write, whether a collection can also be created
in (`create`, which is `false` for an upload collection whose files MCP does not accept), draft and
version settings, the id type, the configured locales, the limits in force and the custom tools the
connection may call. Collection and global descriptions from `admin.description` are included. What
it reports, and what `tools/list` offers, is already narrowed to the user's Payload access; see
[security.md](./security.md#scopes-and-access).

`proposeChanges` is offered only with the `propose` scope and the `changes` option. It writes
nothing and hands the set to your app for review; see [changes.md](./changes.md).

Every input schema is strict. An unknown argument is refused by name.

## Paths and pointers

Every path the plugin accepts or reports is a JSON Pointer. A schema path, as `describeSchema`
uses it, and a pointer into a document differ only in element positions: a schema path writes `*`
for an array element and names a block by its slug, where a document pointer uses a 0-based
index. The schema path `/items/*/heading` is written at `/items/0/heading`, and
`/layout/sections/sectionWrapper/identifier` at `/layout/sections/0/identifier`.

Rich text works differently, because an editor state is a tree rather than a list per type. A
schema path there names the node type, and for a block node its slug. A document pointer enters
the state at `root` and walks `children` by index, counting every child at that level, with the
node's own fields under `fields`. The schema path `/content/block/callout/tone` might be
written at `/content/root/children/3/fields/tone`; only the stored state says which index it
is. `getDocument` with `outline` answers that.

## Describing the schema

Called without `paths`, `describeSchema` describes the root of a collection or global. Pass schema
paths in `paths` to describe deeper nodes, or `expand: true` to get every node reachable from the
root in one response. `expand` stops after 400 nodes and says so.

- A blocks field stops at the block slugs it accepts. Each node carries `next`, the paths for
  those blocks (`/layout/sections/sectionWrapper`). Pass an entry of `next` in `paths` to descend.
  A block is described as it exists at that position, since the same block can accept different
  children elsewhere.
- Constraints travel with the field: `minRows` and `maxRows` on arrays and blocks fields,
  `minLength` and `maxLength` on text, `min` and `max` on numbers. An array is described as a
  node of its own, so the `*` in `/items/*/heading` has something to describe. A group or named tab
  is described only when it has a description or a constraint of its own.
- Field and collection `admin.description` values are included, so guidance written for editors
  reaches the client. A locale-keyed description resolves to the request's language, then the
  configured fallback language, then the first entry. Functions and components are dropped.
- On Payload 4, the top-level node carries `instructions`: the collection or global's configured
  `llmInstructions` plus the saved additional instructions the user may read. Payload 3 has none.
- Fields Payload maintains (`id`, `_status`, `createdAt`, `updatedAt`, `deletedAt`) are never
  listed and cannot be written. `readOnly` fields are listed and refused on write.
- Fields with `admin.hidden`, `hidden`, `admin.disabled` or `virtual`, and join fields, are not
  described and cannot be written. Read tools leave out `admin.hidden` fields too; see
  [security.md](./security.md#hidden-fields).

A path that does not resolve returns an error entry for that path. The other paths in the call
are still described.

## Patching

`patchDocument` applies operations to the current draft, in order.

- Nothing is written unless every operation validates first. A pointer that does not resolve is
  refused with the fields that are valid at that point.
- Adding a block needs `blockType` on the value. Append to a list with `/-` as the last segment.
- Clear a field with `replace` and `null`. An array or blocks field is emptied with `[]` and
  refuses `null`. `remove` works only on list elements, because Payload keeps a field that is
  missing from a write.
- Pass the `updatedAt` you read as `expectedUpdatedAt`. If the document changed since, the write
  is refused. The check is best effort; see [limitations.md](./limitations.md#known-gaps).

The response carries the document's `id` (or the global's slug), `status` and `updatedAt`, plus:

- `publishBlockers`: what still prevents publishing, each with a `path` pointer, a `message` and
  the `field` label. See [Drafts and publishing](#drafts-and-publishing).
- `notApplied`: pointers whose value did not change or cannot be read back by the user, as when
  field-level access denies the update. It is compared against the user's read; see
  [security.md](./security.md#privileged-reads).
- `publishBlockersUnavailable`: the blocker check failed, so an empty list says nothing.
- `adminUrl`: the document in the admin panel, opened in the written locale. It sits at the origin
  of `serverURL`, else of the MCP request.
- `previewUrl`: present when the entity sets `admin.preview` or a `livePreview` URL, in that order.
  The root `admin.livePreview` counts when it lists the slug. A relative URL is resolved against the
  same origin. A preview that throws or returns `null` is left out.

`createDocument` takes a seed in `data`, checked against the collection's fields before the
create. Unknown keys are refused with the valid alternatives, and a top-level `id` is refused. The
document may be incomplete; the response lists its publish blockers.

`duplicateDocument` runs Payload's duplicate: it copies the latest version of a document, the
draft if there is one, in every locale, and appends ` - Copy` to unique text fields. It needs read
access on the source and create access on the copy, and returns what `createDocument` returns. It
leaves out upload collections and collections with `disableDuplicate`.

## Rich text

A `richText` field lists the Lexical node types it accepts in `nodes`. Its `next` carries a path
for every node type with fields of its own: `/content/link` for a link node,
`/content/block/callout` and `/content/inlineBlock/badge` for block nodes. Descending returns the
field list. `upload` nodes are not addressable, because their fields depend on the collection the
node points at.

A field also reports `nodeOptions`, the node properties its editor restricts. An editor built with
`HeadingFeature({ enabledHeadingSizes: ["h4"] })` reports `{ "heading": { "tag": ["h4"] } }`, and
a write with any other heading tag is refused. Lexical stores whatever tag it receives, so this is
the only place the restriction is checked.

A node must be written the way Lexical serializes it, with the values Lexical would write. Payload
does not check this on write, so the plugin does, and a refusal names the property and what
belongs there. A `describeSchema` response that includes a `richText` field ends with a
`nodeProperties` entry stating what each node type carries, in the same words a refusal uses. Its
`text` entry:

```json
{
  "detail": "a number",
  "format": "a number",
  "mode": "a string",
  "style": "a string",
  "text": "a string",
  "type": "a string",
  "version": "a number"
}
```

Pointers continue into the stored state, so a small edit does not rewrite the whole field.
`/content/root/children/2` is a node, `/content/root/children/2/tag` one of its properties, and
`/content/root/children/2/fields/url` a field it carries. The root and a node's `type` cannot be
replaced on their own, and a node property cannot be removed. A state whose root has no children
is refused, because Lexical reads it as empty and throws; clear the field with `null` instead.

Node positions shift when anything is added or removed, and text and paragraph nodes carry no id.
`getDocument` with `outline` returns one line per node with its pointer, its `version` and a text
excerpt. Read it right before patching, remove from the last index to the first, and put a `test`
operation on the node's `type` before writing to a position. `expectedUpdatedAt` still guards the
document as a whole.

## Globals

A global is exposed like a collection and uses the same tools:

```ts
mcpxPlugin({
  collections: { pages: { access: { publish: false } } },
  globals: { "site-settings": { access: { publish: false } } },
});
```

Pass exactly one of `collection` and `global`. `id` is required with `collection` and must be
left out with `global`. JSON Schema cannot express these rules, so the handler enforces them and a
refusal names the argument and the slug.
`findDocuments` and `createDocument` take collections only, since a global always exists.

A global takes `read`, `update` and `publish` access, and no `create` or `delete`.

`expectedUpdatedAt` works as for collections, since Payload adds `updatedAt` to every global,
except on a global that has never been saved; see [limitations.md](./limitations.md#known-gaps).

## Upload collections

An upload collection may be exposed for write. `patchDocument` and `validateDocument` reach it,
and `publishDocument` does under the same `publish` rule as other collections, so a client
can edit the fields the collection declares, such as `alt` or a credit.

The base fields Payload adds (`filename`, `url`, `filesize`, `sizes`) are neither described nor
writable. The focal point is the exception, see [Focal point](#focal-point).

Files go through MCP where the collection sets `upload.mimeTypes`, or where the `mimeTypes` option
names the types MCP may send, see [below](#file-types-for-mcp-only). There, `createDocument` takes
the collection and requires `file`, and `patchDocument` takes `file` to replace the file of an
existing document, keeping its id, so every relation to it shows the new file. `file` is
`{ filename, mimeType, size }`. With it, `patches` may be empty.

A call with `file` writes nothing and returns an `upload`:

```json
{
  "upload": {
    "url": "https://cms.example.com/api/mcpx/upload",
    "method": "PUT",
    "headers": { "content-type": "image/png", "x-mcpx-grant": "<grant id>" },
    "expiresAt": "2026-01-01T12:05:00.000Z",
    "maxBytes": 26214400
  }
}
```

The client PUTs the file there, for example with
`curl -X PUT --data-binary @photo.png -H "content-type: image/png" -H "x-mcpx-grant: <grant id>" <url>`.
The PUT runs the call with the file and answers with its result. The patches and the file land as
one update and one version, and the draft guard decides where it lands as for any write: as a
draft where the collection has drafts, where publishing switches the file, and live otherwise.

`getDocument` with `download: true` reads a document of a readable upload collection as usual and
adds `download: { url, method: "GET", headers, expiresAt }`. The GET to that URL with those headers
returns the file, served by the collection's own `/file/:filename` endpoint as the connection's
user, so it works where `access.read` is not public. It does not combine with `path`, `versionId` or
`diffFrom`.

### Focal point

Where Payload adds a focal point, `describeSchema` lists `focalX` and `focalY`: numbers from 0 to
100, in percent of the width from the left edge and of the height from the top edge. Payload
rounds them to whole numbers. A `patchDocument` that changes either re-crops the image sizes around
the new point, and `createDocument` crops a new file around it. A value outside 0 to 100 fails the
call, and so does a change on a collection with `upload.focalPoint: false`.

On Payload 3 with `sharp` configured, the re-crop writes the size files in place, under the names
the published document already uses. The change therefore applies live at once, also on a
collection with drafts where the write itself lands as a draft, and the `patchDocument` description
says so. The new `focalX` and `focalY` reach the published document when the draft is published.
Payload 4 writes the re-cropped files under new names, so the description makes no such claim
there.

`getDocument` with `image: true` adds the image as MCP image content, so a vision model can see
where to place the point. mcpx reads the original the same way `download` reads it and scales a
copy in memory: turned upright as its EXIF orientation says, at most 1568 pixels on its longer edge,
never enlarged, a JPEG as JPEG and anything else as WebP. Animated images show their first frame.
Nothing is stored. The copy is made with the plugin's `sharp` option, which defaults to the `sharp`
of the Payload 3 config. Payload 4 has no `sharp` in its config, so pass the import you give
`sharpTransformer({ sharp })`:

```ts
mcpx({ sharp });
```

Without `sharp`, or when scaling fails, mcpx returns the original if it is a JPEG, PNG, GIF or WebP
of at most 3.75 MB, which is 5 MB once encoded, and refuses the call otherwise. The original keeps
its EXIF orientation then, so a phone photo can show sideways. The option does not combine with
`path`, `versionId` or `diffFrom`.

### File types for MCP only

A collection that stores any type, or more types than a client should send, names the types for MCP
in the plugin options:

```ts
mcpxPlugin({
  collections: {
    receipts: { mimeTypes: ["application/pdf", "image/jpeg", "image/png"] },
  },
});
```

The admin panel and the collection's other writers are not affected. mcpx reads the type from the
bytes and refuses a file whose content is not of the declared type, so types without a signature,
such as text, CSV and SVG, are always refused. Where the collection also sets `upload.mimeTypes`,
Payload still checks the file against that list.

An upload collection with neither stays patch-only: `createDocument` leaves it out
of its `collection` enum and says why in its description. The requirements and refusals are in
[security.md](./security.md#uploads).

## Drafts and publishing

The `write` scope covers creating and updating, and `publish` adds `publishDocument`. On the
entity, `access.update` and `access.publish` set how far MCP writes reach. Both default to `true`:

| `access.update` | `access.publish` | With `versions.drafts`                                  | Without                         |
| --------------- | ---------------- | ------------------------------------------------------- | ------------------------------- |
| `false`         | any              | no write tool reaches it                                | no write tool reaches it        |
| allowed         | `false`          | writes land as drafts, nothing is published             | refused at startup              |
| allowed         | allowed          | writes land as drafts, and `publishDocument` is exposed | writes change the live document |

`access.create` follows `access.update` unless it is set. `{ create: true, update: false }` lets a
client add documents and change none, as does an entity whose own access allows only the create.

Writing needs reading. `access.read: false` together with a declared `create`, `update` or `delete`
is refused at startup, and the `write` and `delete` scopes imply `read`. A write-only client could
not learn the schema or find an id, and what a patch reports would reveal what it may not read.

`access.publish` on an entity without drafts is refused at startup. Left at its default, publishing
is derived off there. Without drafts there is no draft stage, so a write changes live content; set
`access.update: false` to keep MCP out. That is the only way an MCP write reaches live content apart
from `publishDocument`. Where it happens, the `patchDocument` and `createDocument` descriptions name
those slugs for the connection in question, so a client is not told its writes are drafts when they
are not.

A draft guard enforces this on the Payload operation rather than in the tools, so custom tools
that pass the MCP `req` are covered too. [security.md](./security.md#the-draft-guard) describes it
and lists what it does not cover.

`publishDocument` is the one way to publish. Without `locale`, it publishes every locale in one
write. It checks every locale first and is refused while any locale has publish blockers or the
check fails. Nothing is published then, and the result lists the blockers as `publishBlockers`,
each with its `locale`. A successful publish lists the published locales as `publishedLocales`;
without localization that field is left out. Publishing an unchanged document is accepted and
writes another version. There is no unpublish tool; reverting a published document to a draft is
done in the admin panel.

With `locale`, only that locale is published, and Payload validates only that locale. The other
locales of localized fields stay at their last published state, while non-localized fields go live
from the draft. After the publish, the result lists what the other locales still lack as
`otherLocaleBlockers`, for information only.

The first publish of a document covers every locale, even with `locale`, and is checked the same
way. A document with an incomplete locale cannot go live through MCP until every locale is
complete; see [limitations.md](./limitations.md#known-gaps).

While someone has a collection document open in the admin panel, every MCP write to it is
refused, publishing included. Globals are not checked; see
[limitations.md](./limitations.md#known-gaps).

Payload skips validation on draft saves unless `versions.drafts.validate` is set. After every
write, the plugin runs Payload's field validation over the saved draft and returns the failures
as `publishBlockers`. The write stands, and the client gets a list of what remains. Where
`versions.drafts.validate` is set, Payload refuses an invalid draft and the failures come back as
`validationErrors`. Both use JSON Pointers.

The blocker check after a write validates only the written locale and runs the fields' hooks
again; see [limitations.md](./limitations.md#known-gaps). `validateDocument` runs the same check
without saving. With `locale` it checks that locale; without it, every configured locale, and each
blocker carries its `locale`. Because the hooks run, it carries no `readOnlyHint`.

## Deleting

`delete` is off by default and exists on collections only. Where a collection sets
`access.delete` to `true` or an access function and the connection holds the `delete` scope,
`deleteDocument` deletes one
document. It is refused when the document is unknown, already in trash, changed since
`expectedUpdatedAt` or not deletable by the user. It returns the `collection`, the `id` and
`movedToTrash`. A batch cleanup is one `deleteDocument` call per document.

On a collection with `trash: true` the document moves to trash, as the admin's own delete does.
Without trash it is deleted permanently, and an upload collection's file leaves storage. Set
`trash` on every collection exposed with `access.delete`. Nobody approves a delete: the scope and
Payload's access decide. See [security.md](./security.md#deletes).

## Versions and diffs

Version history has no switch of its own. It follows the connection's read on a collection or global
that has Payload `versions`, with or without drafts. `findVersions` lists the history newest first:
`versionId`, timestamps, `status`, `latest` and `autosave`, without bodies. It follows the `read`
scope. The document's `read` access is checked first, then Payload's `readVersions`, which
defaults to any logged-in user; see [security.md](./security.md#version-history).

A connection that reaches no entity with Payload `versions` has no `findVersions`, and `getDocument`
has no `versionId` or `diffFrom`, so a call that passes them is rejected as an unknown argument.
Once the connection reaches one such entity, those two arguments are refused for any other slug with
`"<slug>" does not expose version history.` `status` is only offered while the connection reaches an
entity with drafts, since only drafts give a version a status. On an entity without drafts,
`findVersions` refuses it.

`getDocument` with `versionId` reads one of those versions instead of the document. `path`,
`outline`, `locale` and `depth` work as usual.

With `diffFrom`, which takes a version id or `"published"` (the newest version with published
status, in any locale), `getDocument` returns `{ from, to, patch }`: the RFC 6902 operations that
turn `diffFrom` into the document read, which is the current draft or `versionId` when given. The
operations use the pointers `patchDocument` takes, `path` limits them to a subtree, and `id`,
timestamps and `_status` are left out. Arrays are compared by position, so a reordered block
shows up as replace operations; see [limitations.md](./limitations.md#known-gaps).

There is no restore tool; [limitations.md](./limitations.md#not-included) says how to revert.
