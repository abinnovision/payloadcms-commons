# @abinnovision/payloadcms-mcpx

![A content model of any size funnels through a fixed set of tools out to one client](https://raw.githubusercontent.com/abinnovision/payloadcms-commons/main/packages/mcpx/assets/header.png)

A [Payload CMS](https://payloadcms.com/) plugin that serves an MCP (Model Context Protocol) server
on one `POST` endpoint. Clients authenticate through Payload auth strategies: OAuth, Payload's own
API keys, or a strategy of your own.

The server has nine tools plus any you add, and that number does not grow with the content model.
A client reads the shape of one collection, block or rich text node at a time through
`describeSchema`, and writes with RFC 6902 JSON Patch operations that the plugin checks against
the real config before anything is saved. Writes land as drafts unless the config allows more,
and each write reports what still blocks publishing.
[`docs/concepts.md`](./docs/concepts.md) explains the model, and
[`docs/security.md`](./docs/security.md) states what a client can reach.

## Install

```sh
yarn add @abinnovision/payloadcms-mcpx
```

| Peer             | Range                                | Needed for             |
| ---------------- | ------------------------------------ | ---------------------- |
| `payload`        | `>=3.88.0 <4 \|\| >=4.0.0-beta.7 <5` | everything (required)  |
| `@payloadcms/ui` | `>=3.88.0 <4 \|\| >=4.0.0-beta.7 <5` | the OAuth consent view |
| `react`          | `^19`                                | the OAuth consent view |

`@payloadcms/ui` and `react` are optional. A deployment that does not serve the admin panel can
leave them out. The package is ESM only, like Payload.

## Setup

With no options, the plugin exposes every collection and global it can serve:

```ts
// payload.config.ts
import { mcpxPlugin } from "@abinnovision/payloadcms-mcpx";
import { buildConfig } from "payload";

export default buildConfig({
  // ...
  serverURL: process.env.SERVER_URL, // for OAuth, a bare origin
  plugins: [mcpxPlugin({})],
});
```

To expose less, list the collections and globals. `collections` is then an exact allow-list:

```ts
mcpxPlugin({
  // pages and posts have versions.drafts enabled
  collections: {
    pages: true, // everything the collection supports
    posts: { access: { publish: false } }, // everything except publishing
    tags: { access: { update: false } }, // read only
  },
  globals: {
    "site-settings": true,
  },
});
```

The plugin adds:

- `POST /api/mcpx`, an MCP endpoint over streamable HTTP. It is stateless and answers with JSON.
- An `mcpx-connections` collection in the admin group "MCP", holding the scopes of each client.
- On the admin user collection (`admin.user`, else the first auth collection): the `mcpx` auth
  strategy, a join field `mcpxConnections` and a cleanup of the user's connections on delete.
- OAuth endpoints and a consent view, where OAuth is on. See [OAuth](./docs/integration.md#oauth).
- A draft guard on every collection and global that turns MCP writes into draft saves.

The consent view is an admin component, so regenerate the import map:

```sh
payload generate:importmap
```

The plugin has `order: 100`, so it exposes the collections of every plugin that runs before it.
Only plugins with `order` above 100 are missed.

### Connect a client

**OAuth.** Point a client at `http://localhost:3000/api/mcpx`. It discovers the rest from the 401,
sends the user to the admin panel, and the user picks the scopes. Claude Code:

```sh
claude mcp add --transport http payload http://localhost:3000/api/mcpx
```

**Payload API key.** For clients that cannot run OAuth, enable `auth.useAPIKey` on the admin user
collection. mcpx documents this option and does not enable it. A user turns on their key in the
admin panel, and the client sends it the way Payload expects:

```sh
claude mcp add --transport http payload http://localhost:3000/api/mcpx \
  --header "Authorization: users API-Key <key>"
```

Replace `users` with the slug of the user collection. Saving a user with an API key creates a
connection with the `read` scope; a key saved before the upgrade gets it on its first MCP request.
The key owner raises it on that connection under MCP > MCP Connections. Payload allows one key per
user, so one headless client per user.

Claude Desktop and the MCP Inspector are covered in
[`docs/integration.md`](./docs/integration.md#connecting-other-clients).

## Options

| Option                      | Default                                                       | Description                                                                                                        |
| --------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `collections`               | every exposable collection                                    | Unset exposes all that are not auth, `admin.hidden`, `payload-*` or mcpx's. Set means an exact allow-list.         |
| `collections.<slug>.access` | allowed                                                       | `read`, `create`, `update`, `publish` and `delete` as `Access` or boolean. `delete` defaults to `false`.           |
| `globals`                   | every global not `admin.hidden`, where `collections` is unset | Globals to expose, with `access.read`, `update` and `publish`. With `collections` set, unset means none.           |
| `scopes`                    | none                                                          | App scopes next to the built-in ones, `{ name: { label } }`, see [Scopes](#scopes).                                |
| `oauth`                     | on with `serverURL` and the database KV                       | `false` turns it off. An object sets `secret` and `clientMetadataHosts`, see [OAuth](./docs/integration.md#oauth). |
| `endpoint.path`             | `/mcpx`                                                       | Endpoint path below the API route.                                                                                 |
| `limits.maxLimit`           | `25`                                                          | Highest `limit` a client may pass to a list tool.                                                                  |
| `limits.maxDepth`           | `1`                                                           | Highest `depth` a client may pass to a read tool.                                                                  |
| `actions`                   | `false`                                                       | Expose annotated endpoints through `runAction`, see [`docs/actions.md`](./docs/actions.md).                        |
| `changes`                   | off                                                           | `{ onPropose }` turns on reviewed change sets, see [`docs/changes.md`](./docs/changes.md).                         |
| `tools`                     | `[]`                                                          | Custom tools, see [`docs/custom-tools.md`](./docs/custom-tools.md).                                                |
| `serverInfo`                | `payloadcms-mcpx` and the package version                     | `{ name, version }` reported to clients.                                                                           |
| `diagnostics`               | `true`                                                        | Expose the server version plus repository and issue links.                                                         |
| `sharp`                     | the Payload 3 config's `sharp`                                | Scales the images `getDocument` shows. On Payload 4, pass the `sharp` import you give `sharpTransformer`.          |

The config only takes access away: `true` exposes everything the entity supports, and a
connection's scopes decide what that connection may do. `access.publish: false` keeps MCP writes as
drafts. On an entity without drafts, a write changes the live document. Version history has no
switch of its own: it follows `read` wherever the entity keeps Payload `versions`. Read
[version history](./docs/security.md#version-history) first.
Mistakes in the options fail at startup. [`docs/integration.md`](./docs/integration.md) lists
every check. The options `userCollection`, `apiKeys` and `auth` were removed in 3.0.

## Tools

| Tool                | What it does                                                       | Needs     |
| ------------------- | ------------------------------------------------------------------ | --------- |
| `listCapabilities`  | Lists what this connection may do. Clients call it first.          | any       |
| `describeSchema`    | Describes the fields at one schema path, with the paths below it.  | `read`    |
| `findDocuments`     | Queries a collection with a Payload `where`, `sort` and `select`.  | `read`    |
| `getDocument`       | Reads a document, a subtree of it, an old version or a diff.       | `read`    |
| `findVersions`      | Lists the version history of a document or global, without bodies. | `read`    |
| `patchDocument`     | Applies JSON Patch operations to the current draft, or a new file. | `write`   |
| `createDocument`    | Creates a draft from a seed, with a file in an upload collection.  | `write`   |
| `duplicateDocument` | Copies a document into a new draft, in every locale.               | `write`   |
| `validateDocument`  | Lists what blocks publishing, without saving.                      | `write`   |
| `publishDocument`   | Publishes the current draft.                                       | `publish` |
| `deleteDocument`    | Deletes a document, or moves it to trash.                          | `delete`  |

Collections and globals use the same tools. A tool that addresses one document takes either
`collection` and `id`, or `global` alone. [`docs/concepts.md`](./docs/concepts.md#tools) lists
every argument.

## Scopes and access

A connection can do something only when the config, its scopes and the user's Payload access all
allow it.

The plugin config sets the upper bound: which collections and globals are exposed, and any
`access` narrowing per operation. Scopes cannot go past it.

### Scopes

A connection holds scopes, and a token or connection row stores only their names:

| Scope     | Grants                                                                     |
| --------- | -------------------------------------------------------------------------- |
| `read`    | Read on every exposed collection and global.                               |
| `write`   | Also create and update, saved as drafts where the entity has drafts.       |
| `publish` | Also publish drafts. Offered only where an entity can publish.             |
| `delete`  | Also delete, or move to trash. Opt-in per collection with `access.delete`. |
| `propose` | Also propose change sets for review. Opt-in with `changes`.                |

`publish` implies `write`, `write`, `delete` and `propose` imply `read`. Add your own under
`scopes`. A name matches `^[a-z][a-z0-9-]*$` and cannot be a built-in name. Tools, actions and
upstreams check them with `hasScope`:

```ts
mcpxPlugin({
  scopes: { reports: { label: "Run site reports" } },
  tools: [
    defineMcpxTool({
      name: "siteReport",
      description: "Builds the site report.",
      access: ({ req }) => hasScope(req, "reports"),
      handler: async ({ req }) => {
        /* ... */
      },
    }),
  ],
});
```

Adding or removing a scope needs no database migration. A connection whose scopes the server no
longer knows is refused until its owner edits it or reconnects the client.

A native-key connection starts at `read`. An OAuth client gets the scopes the user picked on the
consent view: an access level (Read, Edit drafts or Publish), a Delete checkbox where a
collection allows it, and one checkbox per app scope. The owner changes them on the connection's
edit view.

### Access

An exposed collection or global takes Payload `Access` functions under `access`, for `read`,
`create`, `update`, `publish` and, on a collection, `delete`. They only narrow: `false` denies, a
function returning a `Where` limits the documents, and `true` adds nothing. They run after the
scope check, and off MCP the collection's own access applies unchanged.

```ts
mcpxPlugin({
  collections: {
    pages: {
      access: { update: ({ req }) => ({ author: { equals: req.user?.id } }) },
    },
    posts: true,
  },
});
```

A `write` connection then edits only its user's pages, and a `read` connection edits none.

An app scope used as a rule gates one entity, which is how to grant a collection by scope. Without
`crm` the collection is not listed and every call on it is denied; OAuth consent offers `crm` as a
checkbox:

```ts
const crm: Access = ({ req }) => hasScope(req, "crm");

mcpxPlugin({
  scopes: { crm: { label: "Customer records" } },
  collections: {
    customers: { access: { read: crm, create: crm, update: crm } },
  },
});
```

A rule that reads `req.user` caps what a scope does for one user, because a connection never
acts past its user:

```ts
collections: {
  posts: { access: { publish: ({ req }) => req.user?.role === "editor" } },
},
```

The user's Payload access narrows a connection's rights per request: `read` needs the collection's
or global's `read` access, `write` needs `create` or `update`, `publish` needs `update`, and
`delete` needs `delete`. Access that answers with a query counts as allowed, and the query still
applies when the tool runs.

`tools/list` follows the connection. A tool it cannot use is not listed, and each `collection` and
`global` argument lists only the slugs it may use with that tool.

Scopes and access cap Local API calls that carry the MCP `req` with `overrideAccess: false`, on
exposed entities. They do not cap a custom tool that calls with `overrideAccess: true`, builds a
fresh `req`, touches an entity mcpx does not expose or reaches an outside system. Such a tool
checks scopes itself, see [`docs/custom-tools.md`](./docs/custom-tools.md#what-the-cap-reaches).

Scopes are not capped per user; rules cap their effect. Any signed-in user can raise their own
connections to any scope the server offers, and consent stores the grant. A rule on `req.user`,
like the `publish` rule above, makes that grant do nothing for the users it denies, while
entities and tools without such a rule stay open to it. See
[who can manage connections](./docs/security.md#who-can-manage-connections).

## Security

- Every MCP request authenticates through a Payload auth strategy: mcpx's own for OAuth tokens, a
  Payload API key, or a strategy of yours that attaches scopes with `withMcpxAuth`. Admin
  sessions and JWTs alone get nothing. OAuth tokens work only on the mcpx endpoints, never on
  Payload's REST or GraphQL API. A Payload API key keeps its normal REST power, and reaches MCP
  only through its connection. See [Authentication](./docs/security.md#authentication).
- A client acts as its user, and Payload access control applies to what its tools read and write.
- A Payload API key never acts as an admin session: it cannot edit connections or approve OAuth
  consent.
- Deleting a native-key connection moves it to trash and cuts MCP, but it is not a security
  revocation: the key still works on REST and its owner can regenerate it. To revoke a leaked key,
  regenerate or disable it in Payload. See
  [Connections](./docs/security.md#connections).
- Relations are populated only into collections the connection can read.
- A readable folder collection exposes every folder name and, on Payload 3, the `folderType`
  options, which are the slugs of the collections that use folders. It does not expose the
  documents in a folder.
- The read tools leave out fields with `admin.hidden`. `findDocuments` refuses a `where` or `sort`
  that names one, or that goes through a relation into a collection the connection cannot read.
- After a write, the tools re-read the document with full access to report publish blockers.
  Blocker messages can name fields the user cannot read.
- The request body is limited to 4 MB, a JSON-RPC batch to 10 messages, `patchDocument` to 500
  operations and `describeSchema` to 400 paths.
- A file is sent in a second step, a `PUT`, and downloaded with a `GET`, each with a short-lived,
  single-use grant. Only collections with `upload.mimeTypes` or the `mimeTypes` option take files.
  Downloads go through the
  collection's own file access. Payload 4 may store a file under another name, and the plugin
  reports the stored `filename`. See [uploads](./docs/security.md#uploads).
- A delete runs without human approval. Only the connection's `delete` scope, the config's `access.delete`
  and Payload's `delete` access gate it. Collections with `trash` move the document to trash. See
  [deletes](./docs/security.md#deletes).
- Custom tools are trusted code and must apply access control themselves. The scope cap reaches
  only calls that carry the MCP `req` with `overrideAccess: false` on exposed entities.

Open limitations: a filter through a relation into a readable collection ignores that collection's
row-level `read` rule, rich text is not walked for hidden fields, and `admin.hidden` on a row, tab
or collapsible does not reach the fields inside it. Details:
[`docs/security.md`](./docs/security.md).

## Documentation

Upgrading from 2.x, including the 2.1 entity options: [Upgrading to 3.0](./docs/integration.md#upgrading-to-30). From 1.x:
[Upgrading to 2.0](./docs/integration.md#upgrading-to-20).

- [`docs/concepts.md`](./docs/concepts.md): tool arguments, schema paths and pointers, patching,
  rich text, globals, uploads, drafts and publishing, versions and diffs.
- [`docs/integration.md`](./docs/integration.md): the endpoint, startup validation, connections,
  Payload API keys, OAuth, auth strategies, and the in-process client.
- [`docs/custom-tools.md`](./docs/custom-tools.md): defining your own tools.
- [`docs/actions.md`](./docs/actions.md): exposing annotated Payload endpoints through `runAction`.
- [`docs/changes.md`](./docs/changes.md): change sets an agent proposes and a person approves.
- [`docs/upstreams.md`](./docs/upstreams.md): exposing tools of another MCP server (experimental).
- [`docs/security.md`](./docs/security.md): authentication, connections, access, limits and known
  limitations.
- [`docs/limitations.md`](./docs/limitations.md): what the plugin does not do.
- [`docs/standards.md`](./docs/standards.md): test and comment standards for contributors.

## License

Apache-2.0
