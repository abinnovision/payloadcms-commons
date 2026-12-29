# Custom tools

Custom tools use the same `McpxTool` shape as the builtin ones. Pass them in the `tools` option.
Each tool declares who sees it: `access` for a standalone tool, or `collection` and `requires` for
a tool bound to one of your exposed collections. A tool with neither does not start.

The examples need `zod` v4 installed in the app. It is a dependency of the plugin, not a peer, so
a strict package manager does not expose it.

For a fixed tool surface that reuses Payload endpoints, see [actions](./actions.md).

```ts
import { defineMcpxTool } from "@abinnovision/payloadcms-mcpx";
import { z } from "zod";

export const queueForReview = defineMcpxTool({
  name: "queueForReview",
  description: "Marks a page as ready for editorial review.",
  // Listed where the request may update pages.
  collection: "pages",
  requires: "update",
  inputSchema: { id: z.string() },
  handler: async ({ args, req }) => {
    await req.payload.update({
      collection: "pages",
      id: args.id,
      // `reviewRequested` is an illustrative field on the `pages` collection.
      data: { reviewRequested: true },
      overrideAccess: false,
      req,
    });

    return { content: [{ type: "text", text: "queued" }] };
  },
});
```

```ts
mcpxPlugin({
  collections: { pages: { publish: false } },
  tools: [queueForReview],
});
```

## What a handler receives

`handler` receives `args`, `env`, `req` and `extra`. `req` is the request of the MCP call, with
`req.user` set to the acting user and `req.context.mcpx` holding the `principal`, the granted
`scopes` and the optional `allow`. It is the same object as `env.req`. `extra` is the MCP SDK's request context. The
principal is `connection:<id>` for a connection, or the principal a [Payload auth
strategy](./integration.md#scopes-from-a-payload-auth-strategy) attached.

`env` describes what the connection may touch: the slugs it may read, create in, write, publish and delete,
for `collections` and for `globals` (`readable`, `creatable`, `writable`, `publishable`, `deletable` in each,
typed `McpxToolSlugs`), the configured `localization` (`locales` and `defaultLocale`, or `null` when
localization is off), the `limits` in force, and whether file `uploads` are available.

A custom tool is trusted code. Pass `overrideAccess: false` and `req` to every Local API call, as
above: Payload's Local API skips access control by default, and the draft guard only recognises
writes that carry the MCP `req`. [security.md](./security.md#custom-tools-and-custom-auth) lists
what else a custom tool is responsible for.

## Who sees a tool

A standalone tool declares `access`, which receives `{ req }` and appears in `tools/list` only
where it returns `true`. A `Where` counts as denied. Scopes are checked with `hasScope`:

```ts
import { defineMcpxTool, hasScope } from "@abinnovision/payloadcms-mcpx";

export const siteReport = defineMcpxTool({
  name: "siteReport",
  description: "Builds the site report.",
  access: ({ req }) => hasScope(req, "reports"),
  handler: async ({ req }) => {
    /* ... */
  },
});

mcpxPlugin({
  scopes: { reports: { label: "Run site reports" } },
  tools: [siteReport],
});
```

`reports` is an app scope. The consent picker and the connection field offer it by its label, and
a token carries it only if the admin ticked it. A request without the scope never sees the tool.
To type the name, augment `McpxRegisteredScopes`:

```ts
declare module "@abinnovision/payloadcms-mcpx" {
  interface McpxRegisteredScopes {
    reports: true;
  }
}
```

A tool bound with `collection` and `requires` (`read`, `create`, `update` or `delete`) is listed
where the collection's access for that operation is not denied for the request. That access
includes the scope check mcpx adds, so `requires: "update"` needs the `write` scope and the
collection must be exposed. A tool bound to a collection mcpx does not expose fails startup.

A standalone `access` that is a negative check, such as `!hasScope(req, "x")`, is only meaningful
for app scopes that OAuth consent grants. A strategy or `createMcpxClient` caller that never lists
the scope also passes it.

### What the cap reaches

The scope cap and the access mcpx adds to exposed entities apply to Local API calls that carry the
MCP `req` and set `overrideAccess: false`, on collections and globals mcpx exposes. A call with
`overrideAccess: true`, a call on a fresh `req`, and a call on an entity mcpx does not expose is
not capped: the tool owns those cases. A tool that does such a call must check the scope itself,
with `access` or `hasScope`, and decide what the acting user may do. The same holds for tools that
reach other systems, such as an upstream or an external API.

The cap follows `req.context.mcpx`, so a tool that needs a fresh `req` keeps it by passing the MCP
request's user and context to the request factory of its Payload major:

```ts
// Payload 3
import { createLocalReq } from "payload";

const fresh = await createLocalReq(
  { user: req.user, context: req.context },
  req.payload,
);

// Payload 4
import { createPayloadRequest } from "payload";

const fresh = await createPayloadRequest({
  payload: req.payload,
  user: req.user,
  context: req.context,
});
```

Calls on `fresh` with `overrideAccess: false` are then capped like calls on `req`. The context
object is shared, so a hook that writes to it writes to the MCP request's context as well; pass
`{ ...req.context }` to keep them apart. A tool that only needs the user's scopes, for example
before reaching an outside system, checks `hasScope(req, "crm")` instead.

## Reads

The builtin read tools populate relations only into collections the connection can read, and send
any other relation back as its id. A read on `req` does not: it populates into every collection the
user's access allows. Pass `mcpxReadRequest(env)` as `req` to apply the same bound:

```ts
import {
  defineMcpxTool,
  jsonResult,
  mcpxReadRequest,
} from "@abinnovision/payloadcms-mcpx";

export const listPages = defineMcpxTool({
  name: "listPages",
  description: "Lists pages with their relations populated.",
  inputSchema: {},
  handler: async ({ req, env }) =>
    jsonResult(
      await req.payload.find({
        collection: "pages",
        depth: 1,
        overrideAccess: false,
        req: mcpxReadRequest(env),
      }),
    ),
});
```

Use it for reads only; writes keep `req`. It bounds population, not output: neither `req` nor
`mcpxReadRequest(env)` removes `admin.hidden` fields, so a tool that must withhold them filters
its own output. See [security.md](./security.md#hidden-fields).

## Schemas built per request

`inputSchema` may be a function of the env instead of a fixed shape. That is how a tool narrows
an enum to what the connection may use:

```ts
import {
  defineMcpxTool,
  hasScope,
  slugEnum,
} from "@abinnovision/payloadcms-mcpx";

export const whichCollection = defineMcpxTool({
  name: "whichCollection",
  description: "Echoes back one of the collections this connection may read.",
  access: ({ req }) => hasScope(req, "read"),
  inputSchema: (env) => ({
    collection: slugEnum(env.collections.readable),
  }),
  handler: ({ args }) => ({
    content: [{ type: "text", text: args.collection }],
  }),
});
```

`slugEnum` builds an enum of the given slugs; an empty list accepts no value.

`defineMcpxTool` infers the handler's arguments from the input schema in both forms, so `args`
above is `{ collection: CollectionSlug }`, which is `string` without generated Payload types.
Inference works from the shape's static type, so a helper that returns `z.ZodRawShape` leaves
`args` as `Record<string, unknown>`. In that case, state the arguments as the second type
argument: `defineMcpxTool<z.ZodRawShape, Args>({ ... })`. Either way `defineMcpxTool` returns
`McpxAnyTool`.

`description` may also be a function of the env.

## Preparing per request

`prepare(env)` is awaited before every MCP request, ahead of `access`,
`description`, `annotations` and `inputSchema`, so a tool can load the data those read, such as a
cached listing from another service. Keep it cheap once warm. A throw is logged and the request
goes on, so handle failures inside it. Tools sharing one `prepare` function run it once per
request.

`annotations` may also be a function of the env, like `description`.

## Arguments and results

Input schemas are strict for custom tools too; see [concepts.md](./concepts.md#tools).

`jsonResult(value)` and `errorResult(message, extras)` build results in the same format as the
builtin tools. Return `errorResult` for outcomes the client can act on, with an optional `code`
from [standards.md](./standards.md#errors) in `extras`, such as `{ code: "notFound" }`, for
clients to branch on. Thrown errors reach the client as described in
[security.md](./security.md#input-checks).

`isMcpxRequest(req)` tells your own hooks whether a request came through the MCP endpoint.
