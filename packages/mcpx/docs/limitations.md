# Limitations

## Not included

| Not included                             | Why                                                                                                                                                                                                                           |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unpublishing                             | Taking content offline stays a human action in the admin panel.                                                                                                                                                               |
| Approving deletes                        | There is no approval step: a connection granted `delete` deletes directly, see [security.md](./security.md#deletes). The draft guard does not cover deletes.                                                                  |
| Emptying the trash                       | `deleteDocument` moves a document of a collection with `trash` to trash and refuses one already there. Emptying the trash stays a human action.                                                                               |
| Deleting globals                         | A global is a singleton. `access.delete` is refused on a global at startup.                                                                                                                                                   |
| Version history follows read             | Offered wherever the entity keeps Payload `versions` and the connection may read it. Old versions follow `access.readVersions`, which the plugin does not reimplement; see [security.md](./security.md#version-history).      |
| Old versions on Payload 4                | Payload 4 defaults `readVersions` to the collection's `read` access. Under a filtered `read`, old versions are not listed, read or diffed unless `readVersions` allows them.                                                  |
| Upload names on Payload 4                | Payload 4 can store an upload under another name than the one sent. The plugin reports the stored `filename`, so read it from the result.                                                                                     |
| Restoring a version                      | Where the entity keeps versions, pass the old version as `versionId` and the latest as `diffFrom` to `getDocument`, then apply the returned patch with `patchDocument`. It lands as a draft only where the entity has drafts. |
| Files where `upload.mimeTypes` is absent | Payload would store any type there. Upload in the admin panel, then edit the fields through MCP.                                                                                                                              |
| Uploads from a URL or to storage         | The file is sent to the plugin's upload endpoint and buffered, up to 25 MB.                                                                                                                                                   |
| Addressing rich text `upload` nodes      | Their fields depend on the collection the node points at.                                                                                                                                                                     |
| Exposing auth collections                | Their documents carry credentials. Refused at startup, read included.                                                                                                                                                         |
| Live `write` with `localizeStatus`       | Publishing would cover one locale while reporting success, and `_status` would become a per-locale object. Refused at startup unless `access.publish` or `access.update` is `false`.                                          |
| Sessions and streaming                   | The endpoint is stateless and answers every request with JSON. `GET` and `DELETE` answer 405.                                                                                                                                 |

## Known gaps

A `publishDocument` call that covers every locale is refused while any locale has publish
blockers. The first publish of a document always covers every locale, so a document with one
incomplete locale cannot go live in its other locales first through MCP. Complete that locale, or
publish from the admin panel. `validateDocument` without `locale` shows the blockers of every
locale beforehand.

The publish-blocker check after a write validates only the locale that was written. It also runs
the fields' `beforeValidate` and `beforeChange` hooks a second time, so a hook with side effects
fires twice per write. It also fires once per checked locale on each `publishDocument`, and once
per locale on each `validateDocument` call without `locale`. Keep side effects out of those hooks.

`expectedUpdatedAt` is checked before the write, inside a transaction, but the read does not lock
the row. A change landing between the check and the write is not detected.

Document locks are checked for collection documents only. Payload's global update reads
`overrideLock` before the draft guard can set it, so an MCP write to a global goes through while
someone has the global open in the admin panel.

A global that has never been saved has no `updatedAt`. Its first write must leave
`expectedUpdatedAt` out, because passing one is refused as a concurrent change.

Replacing a file through a draft and publishing it leaves the old file in storage, as in the admin
panel. Expired upload grants of a connection are purged when it asks for its next upload, so a
connection that stops uploading leaves its last expired grants in the KV.

Diffs compare arrays by position, so a reordered block shows up as a series of replace
operations rather than a move.

The security limitations are listed in [security.md](./security.md#known-limitations): filtering
through a relation into a readable collection, rich text that is not walked, `admin.hidden` on
containers, and custom tools that are not stripped of hidden fields.

## Actions

Actions are covered in [actions.md](./actions.md). They run under the draft guard:

- An action cannot publish. A publish from a handler is saved as a draft (collections) or refused
  (globals with drafts).
- A bulk `update` with `where` fails, because the guard strips `where`.
- A bulk `delete` with `where` runs unguarded, limited only by the user's Payload delete access.
- Deletes are not guarded.
- `required` inside array rows of an action's input is not enforced. The handler validates nested
  values.

## Change sets

[Change sets](./changes.md#limits) list their limits next to the flow. Not included:

- `publishDocument`, `duplicateDocument`, custom tools and files as operations.
- Approving or rejecting part of a set, and editing a set before approval.
- Rebasing a stale set. The agent proposes again.
- Storage, review state and expiry of pending sets. They belong to the app.

## Upstream tools

[Upstream tools](./upstreams.md) are experimental and limited:

- A client cancel does not reach the upstream call. `timeoutMs` bounds it.
- Results are not streamed, and progress notifications are not forwarded.
- Every call opens a new upstream session, so a tool that relies on the MCP session to keep
  state between calls does not work.
- Only tools are proxied, not the upstream's resources or prompts.
- Schemas are cached for `cacheTtlMs` and refreshed in the background, so an upstream change
  shows up only after the cache expires and the refresh completes.
- The tool list is shared by all users, so an upstream that lists different tools per user is
  not supported.
- Upstream annotations are hints for the client and do not affect `access`.
