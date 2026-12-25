# Integration

## The seed script

[Setup](../README.md#setup) has the script. `payload` is a thunk so that `--help` answers without
connecting to a database. `runDummyCli` destroys the instance it booted and never rejects, so the
script needs no `try`. It sets `process.exitCode` instead of calling `process.exit`, which can
truncate output.

## Reset order

`--fresh` empties `resetCollections` in the order given. List them in reverse dependency order, so
nothing is deleted while another document still points at it. Trashed documents go with them. If a
document cannot be deleted, it stays and the run warns, or on Postgres fails.

Leave out collections that hold people. Clearing `users` can lock a developer out of `/admin`.

## Running without the CLI

`runDummySeeds` is what the CLI calls. Use it from a test, a job or app code. The main entrypoint
reads no argv and writes nothing to stdout:

```ts
import { runDummySeeds } from "@abinnovision/payloadcms-dummy";

const result = await runDummySeeds({ payload, seeds });

expect(result.writes.get("pages")).toMatchObject({ created: 2 });
```

The result has the tally per collection, the seeds in the order they ran, the duration, and how
many documents the replay completed. The call throws on the first failure.

## Reporters

Only the CLI prints. `runDummySeeds` reports to the `reporter` it gets, and to nobody without one.
Every member of `DummyReporter` is optional, so a reporter for an existing logger can be short:

```ts
await runDummySeeds({
  payload,
  seeds,
  reporter: {
    wrote: ({ slug, key, action, reason }) =>
      payload.logger.info(`${action} ${slug} ${key} ${reason ?? ""}`),
    undeclared: ({ slug, key }) =>
      payload.logger.info(`undeclared ${slug} ${key}`),
    warned: ({ message }) => payload.logger.warn(message),
  },
});
```

`wrote` fires for every written entry, also for unchanged and kept documents. A `skipped` action has a
`reason`: `option`, `trashed`, `unowned` or `edited`. An `edited` one has `outdated: true` if the
seed has newer data for it. With `plan`, `planned` receives these events instead.
`called` fires before each `call`, and also in a plan, which does not run it.

## Hooks with side effects

Every write a seed makes passes `context: { dummy: true }` to the Local API. `isDummyWrite` reads
it, so a hook can skip what a seed should not trigger:

```ts
import { isDummyWrite } from "@abinnovision/payloadcms-dummy";

const revalidate: CollectionAfterChangeHook = ({ doc, req }) => {
  if (isDummyWrite(req)) return doc;

  revalidateTag(`page:${doc.slug}`);

  return doc;
};
```

It takes `req` or the hook's own arguments.

## Which flags to use

Put a plain run in the setup script. It creates what is missing, updates what the
[seed owns](./concepts.md#what-the-seed-owns) and deletes nothing. Pass the others by hand:

- `--force` when the seed should win over edits, or when hooks have to run again.
- `--fresh` to replace the content, for example after a block changed its shape.
- `--prune` after you removed entries from the seed. Check with `--plan` first.
- `--only <id>` to work on one seed. A reference to a document of a seed that has never run stays
  unresolved and fails the run.

## A non-empty database

This is a tool for development and tests. A plain run keeps a document that no seed created, even
if its natural key matches. `--force`, `--fresh` and `--prune` give up that protection, and the code of a
`call` never had it.
