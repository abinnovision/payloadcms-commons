# Concepts

## Seeds and entries

A seed is an `id` and a function that returns a list of entries. The runner calls that function for
every seed first and then writes the entries, in the order of the lists. An entry is plain data that
says what to write, which is what lets `--plan` show the outcome without writing.

A [`call`](../README.md#your-own-code) is the exception. It holds code, so a plan can only name it.

## Natural keys

Every write looks for the document whose key matches the data. It creates the document if there is
none, and updates it if the [seed owns it](#what-the-seed-owns). A second run leaves the same
documents with the same ids.

The key is the single unique field a collection declares. A collection with none or several has to
name a field, or a list of fields, in `naturalKeys`. An unclear key is refused, because a wrong
guess would overwrite the wrong document. That happens before anything is written.

An upload's key is the file's basename. A collection that renames files in a hook has to name its
own indexed field, and the run warns if it does not.

## What the seed owns

The seed owns a document it created until something other than a seed run saves it. The same holds
for a global. An edit, a draft, an autosave, an unpublish, a translation and a move to the trash
are such saves. Saves during a run, by hooks or in a `call`, are not.

An entry has one of these outcomes:

| The document                              | The run                            |
| ----------------------------------------- | ---------------------------------- |
| does not exist                            | creates it                         |
| is in the trash                           | keeps it and reports it            |
| is left alone by `keepIfExists`           | keeps it                           |
| was not created by a seed run             | keeps it and reports it            |
| was edited                                | keeps it and reports it            |
| is owned, and the seed's data is the same | writes nothing, counts `unchanged` |
| is owned, and the seed's data changed     | writes it                          |

A reported document is kept whole, without merging in the seed's changes, and is reported again on
every run. For edited ones, the report says for how many the seed has newer data.

"Same data" includes an upload's file and the documents its references resolve to, so an owned
document is repaired after one it points at was recreated.

A document whose key somebody changed, or whose upload file somebody replaced, is still found
through its record. It is not created again, and references still resolve to it. If another document
has the key by now, that one is used, except for uploads.

`--force` writes every declared document and global, and the seed owns what it wrote. It leaves
trashed documents alone and respects `keepIfExists`.

### Undeclared documents

A document that an earlier run wrote is undeclared when no entry, reference or `id` of this run
named it. A plain run reports the ones the seed still owns. `--prune` deletes them, and links
from other documents to them become empty. A required link makes the prune fail instead, after
Payload 3 has already deleted an upload's file. A run with `--only` does not look for
them.

A `doc` behind a condition that is false counts as undeclared, and so does a document of a seed left
out of `seeds`. Edited and trashed documents, globals and collections without timestamps are
never pruned.

### Records

Each written document and global has one record in `payload.kv`, under a key starting with
`payloadcms-dummy:`. It holds the slug, the natural key, the id, `createdAt`, the `updatedAt` after
the seed's last write, hashes of the seed's data and of an upload's file, and the entries that
are not finished. Where `updatedAt` does not
[show every edit](./limitations.md#known-gaps), it also holds a hash of the stored content.

Payload's default KV adapter keeps the records in the `payload-kv` table, so they are dropped,
restored and copied with the data. If they cannot be read, the run fails before any write.

An entry that fails halfway stays unfinished, and the next run completes it if the seed still owns
the document. If a changed `keepIfExists` entry can no longer complete it, the run warns.

## What comes from the Payload config

The seed does not repeat what `payload.config.ts` says about drafts, uploads, unique fields and
locales. A draft-enabled collection is published in every locale the seed writes. A collection with
versions but no drafts is written live.

The reset order has to be configured, because seeds are not collections and it cannot be derived
from them.

## References

`ref("sections", "journal")` is a plain object that sits in the data where the id goes. Before a
write, the writer replaces every reference it can resolve, at any depth: a relationship, a `hasMany`
array, a polymorphic `{ relationTo, value }`, a field in a blocks row, a Lexical link node.

It looks among the documents of this run first and then in the database, which is how `--only` can
run one seed against a seeded database.

## The replay pass

A menu links to pages, and every page renders the menu. No order solves that, so a
reference to a document that does not exist yet is allowed. The writer leaves the field out, and the
runner repeats the whole entry once every seed has finished.

What is left out is the nearest enclosing array element, or else the top-level field. A rich text
state counts as one value, so a paragraph is never written without its link text.

One pass is enough. Every repeated entry is for a document that already exists, and the natural key
is never left out, so by then every key a reference could name is known. A reference that is still
open fails the run, and the error lists the keys that exist.

A `required` field cannot be left out. Payload refuses the write, and the error names the reference
whose entry has to move up.

## Localized writes and shared rows

Payload stores a localized field per locale, but an array's rows are shared between locales unless
the array itself is localized. A write that arrives without the stored row ids replaces the rows,
and the other locales' values go with them. So the writer reads the document back in the locale it
is about to write and copies the stored row ids onto the new data by position.

Position is the only way to match rows, since the seed supplies no ids. Every locale therefore needs
the same number of rows as the default one, and a mismatch is refused with the path.

An array that is itself `localized` has its own rows per locale, and no id is carried from one
locale to another.
