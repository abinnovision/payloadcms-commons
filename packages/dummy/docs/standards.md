# Standards

These rules apply to code in this package.

## Tests

Unit specs sit beside the source file and test one module through its exports. They may build the
fixture config but never boot Payload. A stub without behaviour, such as a config or a `find` that
answers from a map, is fine.

Integration specs live in `test/integration`. They boot Payload on SQLite, in memory, and go through
the library or the CLI. A test that needs a database or Payload's write path belongs here. Never
fake the writer.

- A builder used by two specs moves to `test/builders`.
- Assert what a caller can observe, not call counts, hook identity or private fields. What a
  reporter stub received counts as observable. `index-store.spec.ts` may count queries, because
  caching is what it tests.
- `describe` names the export. `it` states the behaviour in lowercase present tense:
  `it("refuses a ref in the natural key field")`.
- Every test passes alone and in any order. Specs in a file share one database, so give each test its
  own natural keys. Otherwise a reference resolves to another test's document.
- Every test of a refusal also asserts that nothing was written.
- A collection exists in `test/fixtures` for one reason, written next to it.

## Comments

A comment says why, or states a constraint the code cannot show. It describes the current code
only, never its history.

- `/** */` on exports, one to four lines.
- `/* */` for a block inside a function.
- `//` for a single line.

Longer rationale goes in `docs/`. Do not use em-dashes.

## Errors

- Call `fail` for a mistake in the seed itself: a duplicate unit id, a cycle, an ambiguous natural
  key, a reference in a key field. It adds the `[payloadcms-dummy]` prefix.
- Wrap a Payload error with `decorate`, which names the document and keeps the original as `cause`.
- Say what to change. A cycle error names a path through the cycle, an unresolved reference lists the
  keys that exist, and a missing required field names the `dependsOn` that fixes it.
- Throw instead of reporting. A run stops at the first failure.

## Layering

A file imports from its own layer and the ones below. What decides what to write, such as `decide`,
`graph`, `resolve` and `options`, sits below the writer and the runner. `layering.spec.ts` lists the
layers and checks them.

The `.` entrypoint never reads argv or writes stdout. That belongs to `./cli`. The lint config and
`module-boundary.spec.ts` check it.
