# Limitations

## Not included

**No generated content.** There is no faker and no lorem ipsum.

**No JSON or YAML seed files.** A seed is a TypeScript module, checked against your generated types.

**No transactions.** Each write commits on its own, so a run that fails halfway leaves what it had
written, uploaded files included. Fix the cause and run it again.

**No remote uploads.** `upload` takes a local path or a file from memory, so download it first.

**No parallelism.** Entries are written one at a time, in order.

## Known gaps

**A required field cannot hold a forward reference.** Payload validates the first write, before the
target exists. Move the entry that writes the target up, make the field optional, or write a
[placeholder](./recipes.md#circular-required-references) first.

**Every locale needs the same array rows as the default one.** Rows are
[matched by position](./concepts.md#localized-writes-and-shared-rows), so a different number is
refused. Write an array that has to differ per locale in a `call`.

**A locale a seed never writes stays unpublished on Payload 4.** Payload 4 keeps `_status` per
locale on a draft-enabled collection or global with localized fields, and a write publishes only
its own locale. A frontend that falls back to the default locale's content still finds the other
one unpublished. Build the data with
`localized`, which writes every locale.

**A localized natural key is looked up in the default locale.** The database only guarantees that
it is unique per locale. Prefer a field that is not localized.

**Uploads with rewritten filenames need a named key.** Payload renames a file on a collision, a hook
may rename every file, and Payload 4 with local storage renames a file that is sent again
(`hero.png` becomes `hero-1.png`). The seed's record still finds the document, but without the
record the next run creates a second one. Add an indexed text field for the original name and set
`naturalKeys: { media: "name" }`.

**A missing upload file cannot be replaced on Payload 4.** The write fails with `ENOENT`. Restore the
file, or delete the document and run again.

**Each write adds a version.** This applies to every collection with versions, which on Payload 4 is
the default. Unchanged documents are not written and add none, except under `--force`.

**A deleted link counts as an edit where a config has no plain field.** Payload's SQL adapters do not
move `updatedAt` for a global or collection that has only arrays, blocks, localized or `hasMany`
fields and no drafts, such as a navigation global. The seed compares the content there, so a link
that became empty with its target is not repaired until `--force`. Edits go unnoticed only if a hook
on the config itself removes its last plain value.

**Collections with `timestamps: false` are not protected.** Without `updatedAt`, a run cannot
see an edit, so a seed change overwrites it. `--prune` skips these documents, and one whose key
somebody changed is created again. Turn timestamps on, or pass `keepIfExists`.

**A job or hook that saves a document between runs ends ownership.** So do a failed login and a
password reset request on an account, because they move `updatedAt`. The document is reported as
edited on every run until you run that seed with `--force --only <id>`.

**A save made during a run counts as the run's own.** A later seed change can overwrite it, so do not
edit while seeding. If the process is killed, the document it was writing may be reported as
somebody else's. Run that seed with `--force --only <id>`.

**The KV adapter has to be persistent.** With an in-memory adapter, every run treats all documents as
somebody else's. Payload's default adapter keeps the records in the database they describe.

**Entries that set different data on one document write it on every run.** Once edited, it is
always reported as having newer data in the seed. Put the data in one entry if that matters.

**A hand-written Lexical state needs a cast.** A literal rarely satisfies the generated node type.
The [builders](./recipes.md#a-reference-inside-a-lexical-state) need none.

**A reference typechecks in any field.** A relationship id and a text field are both `string` in the
generated types, so a reference in a text field fails only at runtime.
