# Upstream MCP tools

> Experimental. The `@abinnovision/payloadcms-mcpx/upstream` subpath may change in a minor
> release.

`mcpxUpstream` exposes allowlisted tools of another MCP server (an upstream) through the mcpx
endpoint. Each upstream tool becomes a [custom tool](./custom-tools.md): your `access` decides who sees it, mcpx
authenticates the client, and the tool calls the upstream with credentials your code builds from
the request's user.

```ts
import { hasScope, mcpxPlugin } from "@abinnovision/payloadcms-mcpx";
import { mcpxUpstream } from "@abinnovision/payloadcms-mcpx/upstream";
import { APIError } from "payload";

const notes = mcpxUpstream({
  name: "notes",
  url: `${process.env.NOTES_URL}/mcp`,
  access: ({ req }) => hasScope(req, "notes"),
  headers: async (req) => ({
    Authorization: `Bearer ${await notesKeyFor(req)}`,
  }),
  tools: {
    find_notes: true,
    save_note: {
      omit: ["owner"],
      call: (args, { req }) => ({
        ...args,
        owner: `user:${String(req.user?.id)}`,
      }),
    },
  },
});

mcpxPlugin({
  scopes: { notes: { label: "Use the notes service" } },
  tools: [...notes],
});
```

`notesKeyFor` stands for your own lookup of the user's upstream key.

## Tool listing and cache

The descriptions, input schemas and annotations come from the upstream's `tools/list`, cached per
`mcpxUpstream` call. Before each MCP request, mcpx runs the tools' `prepare` hook, which lists the
upstream when the cache is empty or older than `cacheTtlMs` (default 300 000). An empty cache is
filled before the request goes on, so the first `tools/list` already holds the upstream tools. An
expired cache keeps being served while it refreshes in the background, so a changed upstream
schema shows up on the requests after that refresh.

- The listing is skipped where `access` is not `true`, so a connection without the scope never
  contacts the upstream.
- The listing uses `headers(req)` of the request that triggers it and is shared by everyone, so
  the upstream must return the same tool list for every user.
- When `headers` throws (a user without credentials) or the upstream answers 401 or 403 to that
  user's key, the request skips the listing with a debug log and the next request tries again.
  On a cold cache, a concurrent request that joined this listing also goes without the upstream
  tools until its next request.
- Concurrent requests share one listing. It is bounded by `timeoutMs`.
- When the listing fails, the error is logged, the previous listing stays in use, and the upstream
  is not listed again for 30 seconds, so a down upstream does not slow every request. With no
  previous listing, the upstream tools are hidden and the builtins keep working. On a cold cache,
  a hanging upstream delays requests by up to `timeoutMs`, once per backoff window.

An allowlisted tool is hidden, and logged on each listing, when the upstream does not offer it or
its input schema is not a plain object: `anyOf`, `oneOf`, `allOf` or `patternProperties` at the
root, an unresolved `$ref`, or a schema-valued `additionalProperties` at the root. A root without
`additionalProperties`, or with `true`, is accepted and registered strictly, so an unknown
argument is rejected. Nested free-form objects are kept as they are.

Between listings, a changed upstream rejects stale arguments with its own validation, and that
error reaches the client.

## Naming

A tool is named `name` followed by the upstream tool name in PascalCase, split on `_`, `-` and
`.`: `find_notes` becomes `notesFindNotes`. `name` in a tool's rule overrides it. Names follow the
custom tool rules, so a duplicate or a builtin name fails at startup.

## Access

`tools` is a required allowlist keyed by the upstream tool name. Only listed tools are exposed.

`access` is required, and an upstream without it does not start. It takes `{ req }` and must
return `true` for the request to see the upstream's tools or to reach it; a `Where` counts as
denied. Use an app scope, as above, so an admin grants the upstream per connection. No built-in
scope covers it, so a `write` or `publish` connection never reaches an upstream by accident.
Upstream annotations such as `readOnlyHint` are passed to clients as hints and do not change who
sees a tool.

`access` gates the tools of the whole upstream. To expose some of them to fewer connections, split
the upstream into two `mcpxUpstream` calls with different `access` and `tools`.

## Identity

`headers(req)` returns the upstream credentials for `req.user`, on every call. mcpx stores no
upstream credentials and never forwards the client's request headers. A header value with a CR or
LF fails the call as unavailable, and nothing is sent.

Provisioning, storing and rotating the upstream keys is up to the host. Prefer a key per user over
one shared admin key with a user or role header: the upstream then enforces its own access per
user. When `headers` has no credential for the user, throw a public `APIError` with a message the
client can act on.

## `call` and `omit`

`call(args, ctx)` returns the arguments to send. `ctx` is the handler context of a custom tool,
with `req`, `env` and `extra`. The top-level `call` runs first, then the tool's own.

`omit` removes top-level arguments from the schema the client sees, so a client that sends one
is rejected. Set them in `call`. A tool with `omit` needs a `call`, its own or the top-level one,
or startup fails. When the upstream schema lacks an `omit` key, for example after a rename, the
tool is hidden and an error is logged, so the call never goes out without the injected value.

`omit` and the strict check cover top-level arguments only. A nested object, such as a free-form
`filter`, accepts whatever the upstream schema allows, so enforce identity-relevant nested fields in
`call`.

To refuse a call, throw a public Payload `APIError`. Nothing is sent and the client gets its
message:

```ts
throw new APIError("This path is not writable.", 403, undefined, true);
```

## Errors and timeouts

| Situation                              | Result                                                   |
| -------------------------------------- | -------------------------------------------------------- |
| Upstream result, error or not          | Passed through unchanged                                 |
| `call` throws a public `APIError`      | An error result with its message                         |
| Upstream answers with a JSON-RPC error | An error result with its message                         |
| Connection or HTTP error               | `Upstream "<name>" is unavailable.`, the cause is logged |
| Whole call not done within `timeoutMs` | `Upstream "<name>" timed out.`                           |

`timeoutMs` bounds the whole call: connecting, the tool call and closing the session. It defaults
to 30 000 and also bounds the tool listing. Each call opens a new connection to the
upstream and closes it afterwards.

See [limitations.md](./limitations.md#upstream-tools) and
[security.md](./security.md#upstream-tools).
