# Actions

An action is a Payload endpoint on a collection or global that an MCP client can run through one
builtin tool, `runAction`. Annotate the endpoint with `custom.mcpx`; the handler stays as it is.
For tools you write from scratch, see [custom-tools.md](./custom-tools.md).

Actions are off by default. Set `actions: true` on the plugin to collect them:

```ts
mcpxPlugin({ actions: true });
```

## Declaring an action

Put `custom.mcpx` on the endpoint and type it with `satisfies McpxActionMeta`. There is no
runtime helper, and the endpoint stays a plain Payload `Endpoint`.

```ts
import type { McpxActionMeta } from "@abinnovision/payloadcms-mcpx";
import type { CollectionConfig } from "payload";

export const Posts: CollectionConfig = {
  slug: "posts",
  fields: [{ name: "body", type: "textarea" }],
  endpoints: [
    {
      path: "/:id/translate",
      method: "post",
      handler: async (req) => {
        // Your own code goes here; `req.data` holds the validated `args`,
        // `req.routeParams.id` the `id` argument of `runAction`.
        const { targetLocale } = req.data as { targetLocale: string };

        return Response.json({ id: req.routeParams?.id, targetLocale });
      },
      custom: {
        mcpx: {
          name: "translate",
          description: "Translate this post into a locale.",
          fields: [{ name: "targetLocale", type: "text", required: true }],
        } satisfies McpxActionMeta,
      },
    },
    {
      path: "/count",
      method: "get",
      handler: async (req) => {
        const { totalDocs } = await req.payload.count({
          collection: "posts",
          req,
          overrideAccess: false,
        });

        return Response.json({ totalDocs });
      },
      custom: {
        mcpx: {
          name: "countPosts",
          description: "Count the posts the caller can read.",
          requires: "read",
        } satisfies McpxActionMeta,
      },
    },
  ],
};
```

Pass `req` and `overrideAccess: false` on every Local API call, as in
[custom-tools.md](./custom-tools.md): Payload's Local API skips access control by default.

| Property      | Notes                                                                                  |
| ------------- | -------------------------------------------------------------------------------------- |
| `name`        | camelCase, unique per collection or global.                                            |
| `description` | Shown to the client in `listCapabilities`.                                             |
| `requires`    | `'read'`, `'create'`, `'update'` or `'delete'`. Defaults to `'update'`.                |
| `access`      | Optional Payload `Access`. Must also return `true` for the request; a `Where` denies.  |
| `fields`      | Payload fields that describe the input. Optional; without them no `args` are accepted. |

A malformed annotation fails startup with `InvalidConfiguration`. So do a duplicate name, a path
parameter other than `:id`, a wildcard, a disallowed method, `requires: 'delete'` on a global, a
disallowed field type, and `custom.mcpx` on a root `config.endpoints` entry (actions live on
collections and globals only).

## Where an action applies

mcpx infers the kind from where the endpoint lives and its path:

| Endpoint                             | Kind       | `runAction` arguments |
| ------------------------------------ | ---------- | --------------------- |
| On a global                          | global     | `global`, no `id`     |
| On a collection, path contains `:id` | document   | `collection`, `id`    |
| On a collection, no `:id`            | collection | `collection`, no `id` |

A document action without `id` is refused, and so is a collection or global action with one. Methods
are `get`, `post`, `put`, `patch` and `delete`.

## Calling an action

1. `listCapabilities` lists the actions the connection can reach, per entity, with `name`, `scope`,
   `method`, `requires` and `description`.
2. `describeSchema({ collection | global, action })` returns the input fields. An action without
   fields returns an empty list.
3. `runAction({ collection | global, action, id?, locale?, args? })` runs it.

An action is reachable when `actions` is on, the entity is exposed, the entity's access allows the
action's `requires` operation for the request, and its `access`, if any, returns `true`. The
operation maps to the connection's scopes: `read` needs `read`, `create` and `update` need `write`,
and `delete` needs `delete`, as for the builtin tools. A document action checks the operation on
the document. `runAction` is absent
from `tools/list` when nothing is reachable. For a document action, mcpx first reads the document
with the caller's access, so an unreadable `id` answers "Not found".

`runAction` is a reserved tool name. A custom tool with that name fails startup.

## Input fields

`args` is checked before the handler runs:

1. Unknown names and read-only fields are refused.
2. Each top-level field is run through its Payload validator, so `required`, `options` and type
   rules apply. Problems come back with JSON pointers, and the handler is not called.
3. An action without `fields` accepts no `args`.

Allowed field types are `text`, `textarea`, `number`, `checkbox`, `select`, `radio`, `email`, `date`,
`json` and `code`, plus `group` and `array` of those. Anything else, including `relationship`,
`upload`, `richText`, `blocks`, `join` and any `localized` field, fails startup.

Values nested inside a `group` or `array` get a shape check only. `required` inside array rows is
not enforced. Validate nested values in the handler.

## What the handler can rely on

The handler runs in process, with a request derived from the MCP call. It may rely on:

- `req.user`: the caller, the same object as in the MCP request.
- `req.data`, `await req.json()` and `await req.text()`: the `args`. `text()` returns
  `JSON.stringify(args)`.
- `req.routeParams.id`, a string, for document actions. `req.routeParams.collection` or
  `req.routeParams.global`.
- `req.query` and `req.searchParams`: for `get` only. `req.query` is the `args` as given, and
  `req.searchParams` carries the string, number and boolean ones as strings.
- `req.locale` and `req.fallbackLocale`.
- `req.context`: a copy that carries `mcpx`. Writes to it stay local.
- `req.payload`, `req.i18n`, `req.t`, and Local API calls with `{ req }`, which get their own
  transaction and data loader.

It must not rely on:

- `req.formData()`, `arrayBuffer()`, `blob()` and `clone()`. They fail and reach the client as
  "Internal error".
- Multipart bodies and `req.file`.
- `req.url` and `req.headers`: they belong to the MCP request.
- `req.payloadAPI`: `'REST'` over HTTP, `'local'` for in-process clients.
- `bodyUsed`: it may be true.
- Response headers: they are dropped.

## Responses

The handler must return JSON. Any other content type, including `text/event-stream`, is refused
with "The action ran, but its response is not JSON." for a 2xx response and "Action returned a
non-JSON response." for any other. A body over about 1 MB (counted in characters) is an error. A 2xx
response becomes the tool result. A non-2xx response becomes a tool error carrying the response's message. A thrown
public `APIError` keeps its message; any other error reaches the client as "Internal error" and is
logged with the action and entity. An error without "The action ran" does not prove that nothing ran:
a handler may write and then fail.

## Drafts

Writes that pass `req` go through the [draft guard](./security.md#the-draft-guard): they are saved
as drafts on entities with drafts enabled, and go live on entities without drafts. A publish on a collection is saved as a draft instead, and a publish on a global with
drafts is refused. An action can never publish.

- A bulk `update` with `where` fails, because the guard strips `where`.
- A bulk `delete` with `where` runs unguarded, limited only by the user's Payload delete access.
- Deletes are not guarded.
- A handler that builds its own request without the MCP marker escapes the guard.

See [limitations.md](./limitations.md#actions) and [security.md](./security.md#actions).

## Enabling actions on an existing setup

Once `actions: true` is set, existing scopes cover actions. A connection with the `write` scope
reaches every `posts` action whose `requires` is `update` (the default) and that the `posts`
`update` access allows, with no new consent. At startup mcpx logs each action with its kind,
method and `requires`. With `actions` unset, annotated endpoints on exposed
collections and globals are ignored, and one note says how many.
