# Integration

## The endpoint

The plugin mounts the MCP endpoint at `endpoint.path` below Payload's API route, so
`/api/mcpx` by default. It speaks MCP over streamable HTTP, stateless and with JSON responses:
every request builds a fresh server, and no session is kept between requests. `GET` and `DELETE`
on the same path answer 405.

A request that no Payload auth strategy authenticated for MCP gets HTTP 401 with JSON-RPC code
`-32001` and a `WWW-Authenticate: Bearer` header. With OAuth on, the header links the resource
metadata. The size limits are listed in [security.md](./security.md#limits).

## Diagnostics

By default the server reports the repository as `websiteUrl` in its server info, and
`listCapabilities` returns a `server` block with the server name and version and links to the
repository and the issue tracker. A client can use it to file a useful bug report.
`diagnostics: false` removes both.

## What is exposed

Without `collections`, the plugin exposes every collection that is not an auth collection, not
`admin.hidden` (a function counts as hidden), not `payload-*` and not one of mcpx's own, plus every
global that is not hidden. Each gets `read`, `write` and `publish` where the entity supports them,
and never `delete`. An entity or operation the plugin cannot serve, such as a collection with
`timestamps: false`, is skipped or reduced with one `info` line at startup instead of failing it.

With `collections` set, it is an exact allow-list, and a mistake in it fails startup. `globals`
then defaults to none. Set `globals` as well to expose some.

Exposure is computed when the plugin runs. The plugin has `order: 100`, so it sees the collections
of every plugin that runs before it. A collection added by a plugin with `order` above 100 is not
exposed, because it has no draft guard; `onInit` logs such collections once. Give that plugin a
lower `order` or list nothing for it.

## Startup validation

The plugin checks its options when Payload builds the config and throws `InvalidConfiguration`
for any of these:

- a collection or global slug that does not exist, or an auth collection exposed under
  `collections`, read included, since its documents carry credentials such as the decrypted
  Payload API key of every user;
- no auth collection and no `admin.user`: mcpx acts as the admin user collection, and Payload adds
  its default `users` only after plugins ran;
- an exposed `payload-*` collection or global other than Payload 3's folder collection, or an
  mcpx collection;
- a collection that already uses the `mcpx-connections` slug or the legacy key slug, or a user
  collection with a field named `mcpxConnections`;
- a removed option: `userCollection`, `apiKeys`, `auth` or `folders`, see
  [Upgrading to 3.0](#upgrading-to-30);
- an exposed Payload 3 folder collection that Payload does not add, because no collection has
  `folders: true`, or that has auth, trash, upload or versions from `folders.collectionOverrides`,
  checked in `onInit`;
- `delete` on a folder collection, since deleting a folder also deletes its subfolders with full
  access; on Payload 4 this covers every collection with `folders`, `tags` or `hierarchy`, checked
  in `onInit`;
- an entity value that is not `true` or an object, including `false` (remove the entry to hide the
  entity), and an object key other than `read`, `write`, `publish` and, on a collection,
  `delete`;
- a `read`, `write`, `publish` or `delete` value that is not `true` or `false`, including the
  old `write: "draft"` and `write: "live"` and the removed `delete: "unattended"`;
- `publish: true` on an entity without `versions.drafts`, or with `write: false`;
- `write: true`, `publish: true` or `delete` on an entity with `read: false`, since each needs read;
- `publish: false` on an entity without `versions.drafts`, since every write there goes live;
- `write` on a collection with `timestamps: false`, since the concurrency check needs `updatedAt`;
- a live `write` on an entity with `versions.drafts.localizeStatus` while Payload 3's
  `experimental.localizeStatus` is on, which is not supported yet;
- two exposed collections, or two exposed globals, whose slugs map to the same camelCase
  capability name;
- a preset name that does not match `^[a-z][a-z0-9-]*$`, is `read`, `write` or `everything`, or
  lacks a `label` and a `capabilities` object;
- a custom tool name that does not start with a letter, holds anything other than letters and
  digits, repeats another, or reuses a builtin name;
- `limits.maxLimit` below 1 or `limits.maxDepth` below 0, or either not an integer;
- an `oauth` object without a `serverURL` that is a bare origin, and, in `onInit`, a replaced
  database KV adapter.

With the OAuth default, a missing or malformed `serverURL`, or a replaced KV adapter, does not fail
startup: OAuth stays off and `onInit` logs one warning with the reason. Set `oauth: false` to
silence it. An `oauth.secret` under 32 characters fails the config build, with an error from the
OAuth library.

## Connections

Every client that reaches MCP is a row in the `mcpx-connections` collection, shown in the admin
panel under MCP > MCP Connections. The row says who the client acts as, how it connected, and
what it may do. It also lists in a join field `mcpxConnections` on the user's own document.

| Field        | Meaning                                                                         |
| ------------ | ------------------------------------------------------------------------------- |
| `user`       | The user the client acts as. Read-only.                                         |
| `source`     | `oauth`, `apiKey`, or `legacyKey` (a migrated 2.x key). Read-only.              |
| `name`       | A label. For OAuth it is the client's name, for a native key "Payload API key". |
| `preset`     | What the client may do, by name. See [Presets](#presets).                       |
| `expiresAt`  | Optional. The connection is refused from then on.                               |
| `lastUsedAt` | Read-only, updated at most once an hour.                                        |

Users read and update only their own connections. Nobody creates a row by hand: OAuth consent and
the first request with a Payload API key do. Trashing a row cuts the client off.

### Payload API keys

For clients that cannot run OAuth, such as a script or a headless agent, use Payload's own API key
support on the admin user collection. mcpx documents this and does not enable it, because enabling
`useAPIKey` also lets that key call Payload's REST and GraphQL API:

```ts
{
  slug: "users",
  auth: { useAPIKey: true },
  fields: [/* ... */],
}
```

A user enables their key in their user document and sends it in Payload's header format:

```
Authorization: users API-Key <key>
```

`users` is the slug of the admin user collection. Saving a user with an API key creates the user's
connection with the `read` preset, in the same transaction as the save, so the owner can raise it
on the connection's edit view before the client connects. A key saved before mcpx did this gets
its connection on its first MCP request instead. Payload allows one key per user, so a user has one
headless client. Other sources of the key, and keys of a collection other than the admin user
collection, get 401.

Deleting the row moves it to trash and MCP refuses the key, but the key still works on REST and
GraphQL; to revoke a leaked key, regenerate or disable it in Payload. A trashed row is never
re-created, and restoring it resets it to `read`. The key cannot manage its own row: its owner, a
service user included, does that signed in to the admin panel. See
[Connections](./security.md#connections).

### Presets

A preset is a named set of capabilities, capped by the config and then by the user's Payload
access. Three are built in:

- `read`: read on every exposed collection and global;
- `write`: also write and publish;
- `everything`: also delete, and every custom tool.

Define more under `presets`, keyed by a name that matches `^[a-z][a-z0-9-]*$`:

```ts
mcpxPlugin({
  presets: {
    "tags-only": {
      label: "Tags only",
      capabilities: {
        collections: { tags: { read: true, write: true } },
        tools: { myCustomTool: true },
      },
    },
  },
});
```

`capabilities` takes the same shape as a strategy's, see
[Capabilities from a Payload auth strategy](#capabilities-from-a-payload-auth-strategy). A
connection stores only the name, so adding or removing a preset needs no migration. A connection
whose preset was removed is refused with 401 and one warning in the log until its owner picks
another.

### Connecting other clients

Claude Desktop cannot send headers itself, so it goes through `mcp-remote`:

```json
{
  "mcpServers": {
    "payload": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://localhost:3000/api/mcpx",
        "--header",
        "Authorization: users API-Key <key>"
      ]
    }
  }
}
```

Without the `--header` pair, `mcp-remote` connects through OAuth. To try the endpoint by hand, run
`npx @modelcontextprotocol/inspector` and choose the Streamable HTTP transport with the same URL.

### Admin components

The consent view comes from `@abinnovision/payloadcms-mcpx/admin`, so it must be in the import
map:

```sh
payload generate:importmap
```

The plugin registers the view whatever its options and environment, so the import map is the same
wherever it is generated.

Without the entry the OAuth consent page is blank and no client can connect through OAuth. The
endpoint is unaffected.

## OAuth

OAuth is on by default. MCP clients connect without a pasted key: the user signs in to the admin
panel, picks a preset, and the client receives its own tokens.

```ts
export default buildConfig({
  serverURL: process.env.SERVER_URL, // for example "https://cms.example.com"
  admin: { user: "users" },
  plugins: [
    mcpxPlugin({
      // oauth: false, // turns it off
      // oauth: { secret: process.env.MCPX_OAUTH_SECRET, clientMetadataHosts: ["claude.ai"] },
    }),
  ],
});
```

| Option                      | Default                         | Description                                                                    |
| --------------------------- | ------------------------------- | ------------------------------------------------------------------------------ |
| `oauth.secret`              | derived from the Payload secret | Seals the OAuth state. At least 32 characters.                                 |
| `oauth.clientMetadataHosts` | any host                        | Hosts allowed to serve client metadata documents, for example `["claude.ai"]`. |

It turns on when `serverURL` is a bare origin and Payload's database KV adapter is in use. Without
those it stays off and `onInit` logs one warning with the reason. An `oauth` object turns it on
explicitly and fails startup on a bad `serverURL`.

Turning it on adds public endpoints, reachable without authentication. Paths below the API route,
with the default `endpoint.path`:

- `/mcpx/oauth/authorize`, `/token`, `/register`, `/revoke` and `/jwks`;
- `/mcpx/oauth/.well-known/openid-configuration`, the authorization server metadata;
- `/mcpx/oauth/.well-known/oauth-protected-resource`, the resource metadata;
- `/mcpx/oauth/decide`, which the consent view posts to.

Clients find everything from the MCP endpoint's 401: its `WWW-Authenticate` header links the
resource metadata, which names the authorization server. Registration stores nothing: the client's
data is sealed into its `client_id`. Fetches of client metadata documents share a global rate
limit, and a row is written only after a signed-in user consents. The consent view is the admin
view `/admin/mcp/authorize`. A client signing out can post its access or refresh token to
`/revoke`, advertised as `revocation_endpoint`, which trashes the connection.

### Requirements

- `serverURL` set to a bare origin, without a path or trailing slash. The plugin checks it when
  Payload builds the config, so it must also be set for every Payload CLI command
  (`payload migrate:create`, `payload generate:importmap`, `payload generate:types`) and for
  `next build`, in CI included.
- Payload's database KV adapter, the default. A config that replaces `kv` turns the default off,
  and an `oauth` object with it fails in `onInit`.
- The `mcpx-connections` collection. On Postgres and SQLite, create its migration with
  `payload migrate:create` and run it. Mongo needs no migration, but its connection writes are not
  covered by CI.
- The consent view in the import map. Rerun `payload generate:importmap`; without it the view is
  blank.

The consent view and the login are the admin user collection's.

### OAuth connections

Each approved consent creates one `oauth` row in `mcpx-connections`. Connecting the same client
again creates another row, so there is one row per consent. Users see and change only their own
connections. Delete a connection to revoke it: OAuth rows are the only ones that can be deleted
permanently, and trashing one clears its tokens at once.

The consent view offers the built-in presets and every app preset, as the config currently
defines them.

An access token lives 1 hour and a refresh token 30 days. Each refresh issues a new pair and
starts the 30 days again, so a client used at least once a month stays connected. A connection
unused for 30 days, or past its `expiresAt`, is refused, and deleted by the next purge, which runs
when a connection is issued or refreshed. The purge touches only OAuth rows, trashed ones
included, never a native-key row. `lastUsedAt` is updated on refresh, so it lags real use by up to
an hour.

### Cross-site connects

Hosted clients, such as a web app on another domain, open `/authorize` from their own site.
Payload drops its auth cookie on that cross-site request, so the user is asked to log in on every
connect, even with an admin session. After the login, the flow completes.

### Optional: root well-known paths

Clients find the metadata below the issuer without any extra route. Clients that only try the
root paths of RFC 8414 and RFC 9728 can be served with a rewrite in `next.config`:

```ts
const nextConfig = {
  async rewrites() {
    return [
      {
        source: "/.well-known/oauth-authorization-server/api/mcpx/oauth",
        destination: "/api/mcpx/oauth/.well-known/openid-configuration",
      },
      {
        source: "/.well-known/oauth-protected-resource/api/mcpx",
        destination: "/api/mcpx/oauth/.well-known/oauth-protected-resource",
      },
    ];
  },
};
```

### Optional: framing headers

The plugin cannot set headers on an admin view. To keep the consent view out of frames, add them
in `next.config`:

```ts
const nextConfig = {
  async headers() {
    return [
      {
        source: "/admin/mcp/authorize",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        ],
      },
    ];
  },
};
```

Do not add `form-action` to that policy, and do not set `Referrer-Policy: no-referrer` on the
admin. See [security.md](./security.md#oauth).

## Capabilities from a Payload auth strategy

A Payload auth strategy on the user collection can hand capabilities to the endpoint, for example
to authenticate an agent with a short-lived token instead of a connection. The strategy returns its
user through `withMcpxAuth`, with a principal and the capabilities it grants:

```ts
import { withMcpxAuth } from "@abinnovision/payloadcms-mcpx";

const agentStrategy: AuthStrategy = {
  name: "agent-token",
  authenticate: async ({ headers, payload }) => {
    const token = await findAgentToken(payload, headers.get("authorization"));

    if (!token) {
      return { user: null };
    }

    const user = await payload.findByID({
      collection: "users",
      id: token.userId,
      depth: 0,
    });

    return {
      user: withMcpxAuth(
        { ...user, collection: "users", _strategy: "agent-token" },
        {
          principal: `agent:${token.sessionId}`,
          capabilities: {
            collections: { pages: { read: true, write: true, delete: true } },
            tools: { myCustomTool: true },
          },
        },
      ),
    };
  },
};
```

Add it to the admin user collection's `auth.strategies`. Payload runs it before any endpoint, so the
MCP endpoint finds the attached auth on `req.user` and acts as that user. On Payload 3 the strategy
sets `_strategy` itself. This is also the way to move 2.x `auth.resolve` logic: a strategy replaces
the resolver.

- `capabilities` is keyed by collection slug, global slug and tool name, and takes `read`,
  `write`, `publish` and `delete` per entity. The config caps it as it caps a preset.
- `principal` binds upload grants. It must match `^[a-z][a-z0-9-]*:[A-Za-z0-9_-]+$`, such as
  `agent:42`. Keep it stable for as long as a grant should carry over, for example per
  conversation rather than per token. Name the source before the colon after what issues it, such
  as `agent` or `flue-thread`. The `connection:` prefix is reserved for connections, and a
  strategy that attaches it is refused and logged.
- The upload PUT and download GET of a strategy's grant must send the strategy's credential again,
  so Payload resolves the same principal and user on them.
- The strategy's user cannot use the connections collection. `strategyAuthOf(req.user)` tells your
  own code whether a request carries attached auth.
- The strategy's credential authenticates Payload's REST and GraphQL API as well, under the
  user's access control but outside the plugin's capabilities and draft guard. Guard it like a
  session.

`req.context.mcpx` carries the principal on such a request.

mcpx also registers a strategy, `mcpx`, on the admin user collection for OAuth tokens (and 2.x
keys until 4.0). It authenticates only requests that mcpx's own endpoint handlers marked, so an
OAuth token never authenticates Payload's REST or GraphQL API.

## In-process client

Code running inside the Payload app, such as an agent of your own, can use the same tools without
HTTP or an API key. `createMcpxClient` from `@abinnovision/payloadcms-mcpx/local` returns an MCP
`Client` connected in memory to the server the endpoint would build:

```ts
import { createMcpxClient } from "@abinnovision/payloadcms-mcpx/local";

const client = await createMcpxClient(payload, {
  user: { ...user, collection: "users" },
  capabilities: {
    collections: { pages: { read: true, write: true } },
    globals: { header: { read: true } },
    tools: { myCustomTool: true },
  },
});

const { tools } = await client.listTools();
const result = await client.callTool({ name: "getDocument", arguments: { ... } });

await client.close();
```

`capabilities` takes the same shape as a strategy's. The config caps it as it caps a preset, so
anything the config does not expose is ignored. Writes are drafts where a connection's would be,
and `req.context.mcpx` is stamped without a principal.
A grant with `delete: true` offers `deleteDocument`, which deletes without an approval step.

The caller vouches for `user`: nothing authenticates it, and Payload's access control runs as that
user. `user` must be from the user collection, carry its `collection` and have an `id`. Without a
connection there is nothing to upload against, so file uploads are unavailable. Call `getPayload`
first, as the client needs the plugin initialized.

## Upgrading to 3.0

### Upgrading from 2.x

3.0 replaces API keys with connections and authenticates only through Payload auth strategies.
Existing keys keep working until 4.0 and are copied into connections by a migration. Do these in
order:

1. **Stay on Payload 3 until the migration ran.** 2.1.0 supports only Payload 3. Upgrade mcpx on
   Payload 3, migrate, and only then move to Payload 4.
2. **Upgrade the package** and remove the removed options: `userCollection`, `apiKeys`,
   `auth.resolve` and `delete: "unattended"`. See the table below. If the config sets `apiKeys.slug`
   or `apiKeys.overrideCollection`, move them to `legacyApiKeys: { slug, overrideCollection }`
   before generating any migration; the old `apiKeys` option is refused at startup. The old
   collection stays as a hidden, read-only table, so the schema migration does not drop its data.
   Leave `legacyApiKeys` out when the slug was the default `mcpx-api-keys` and nothing was
   overridden.
3. **Create the schema migration.** Mongo has no schema migration and skips this step:

   ```sh
   payload migrate:create mcpx-connections
   ```

   It adds `mcpx_connections` and leaves the legacy table alone. Check that it drops nothing from
   the legacy table.

4. **Create a blank data migration** that sorts after it:

   ```sh
   payload migrate:create mcpx-legacy-keys
   ```

   Replace its body with a re-export:

   ```ts
   export { up, down } from "@abinnovision/payloadcms-mcpx/migrations";
   ```

   Make sure `migrations/index.ts` lists it, since `prodMigrations` imports that file.

5. **Run `payload migrate`.**
6. Regenerate the import map and types: `payload generate:importmap`, `payload generate:types`.

`up` copies each enabled, unexpired 2.x key into a `legacyKey` connection through the local API,
inside the migration's transaction. It logs each row, warns for each row whose rights it had to
widen or narrow, and logs a summary. A key maps to the smallest preset that covers it: any custom
tool or `delete` gives `everything`, else `write` or `publish` gives `write`, else `read`. Disabled
and expired keys are skipped and logged. Running `up` again copies nothing, trashed slots included.
Run the migration before changing `collections`, `globals` or `tools`: removing an entity drops its
checkbox column, and unsetting `collections` drops them all. The mapping reads a dropped column as
unticked, so a changed config can narrow a copied key and never widen it.

`down` deletes exactly the connections that `up` copied, and nothing else. OAuth and native-key
connections made after the upgrade stay. Preset edits made on copied rows are lost. Rows an owner
trashed stay in trash, so a revoked key is never re-created.

To cut off a migrated 2.x key, trash its connection rather than setting its `expiresAt`: `down`
then `up` copies every untrashed key again from its 2.x row, and the expiry is lost.

Until 4.0, a 2.x key works as a bearer token (`Authorization: Bearer <key>`) once its row exists,
and logs one deprecation warning per row per process. A bearer key with no row gets 401 and a
log line asking for the migration. 4.0 removes the legacy collection, the `legacyKey` source and
`legacyApiKeys`. Move clients to OAuth or to a Payload API key before then.

What else changes for your users:

- **Every Payload API key gains read-only MCP.** Each key on the admin user collection gets a
  connection at `read` when its user is saved, or on its first MCP request for a key saved before
  the upgrade. Owners raise it on the connection. Hosts that do not want this keep `useAPIKey` off
  until users are informed.
- **One headless client per user**, since Payload allows one key per user.
- **Upload grants are orphaned.** A grant's principal changed from the key id to
  `connection:<id>`. Grants expire on their own, within 5 minutes. The per-client limit messages
  say "This client" instead of "This key".
- **OAuth is on by default** when `serverURL` and the database KV are present. This adds public
  endpoints: the authorization server and resource metadata, `register`, `authorize`, `token`,
  `revoke`, `jwks` and `decide`, under `{routes.api}{endpoint.path}/oauth`. Set `oauth: false` to keep it
  off. See [OAuth](#oauth).
- **The `mcpx-grants` collection never shipped**, so there is nothing to migrate from it.
- **Deletes run without approval.** 3.0 removed the confirmation step, the confirmations endpoint,
  the waiting-calls panel and `runConfirmed`, and pending confirmations are dropped. A connection
  whose preset grants `delete` deletes directly. `deleteDocument` no longer takes `reason` and
  returns `{ collection, id, movedToTrash }`. `delete: "unattended"` is refused at startup, and the
  migration drops the unattended flag from copied keys and logs it.
- **Deleting a connection moves it to trash**, and only OAuth connections can be deleted
  permanently. Restoring a native-key connection brings it back at `read`.
- **Deleting a user removes their connections first.** 2.x could not delete a user who had keys on
  Postgres.
- **The setup guide drawer and the capability matrix are gone**, and with them the stored
  checkboxes. Code-defined presets replace them.
- **`collections` is optional.** Unset exposes every exposable collection and global with `read`,
  `write` and `publish`. A set `collections` stays an exact allow-list, so existing configs do not
  widen.

| 2.x                                          | 3.0                                                            |
| -------------------------------------------- | -------------------------------------------------------------- |
| `userCollection`                             | removed; `admin.user`, else the first auth collection          |
| `apiKeys.slug`, `apiKeys.overrideCollection` | `legacyApiKeys.slug`, `legacyApiKeys.overrideCollection`       |
| `apiKeys.setupGuide`                         | removed                                                        |
| `auth.resolve`                               | a Payload auth strategy that returns `withMcpxAuth(user, ...)` |
| `delete: "unattended"`                       | removed; use `delete: true`                                    |
| key checkboxes and the matrix                | `presets` and the `preset` field of a connection               |
| `McpxAuthResult`, `apiKeyId`                 | removed; `req.context.mcpx` carries `principal`                |
| `McpxCapabilityMatrix`, `McpxSetupGuide`     | removed from `./admin`                                         |

New exports: `mcpxUserCollection`, `mcpxExposureOf`, `MCPX_CONNECTIONS_SLUG`, the type
`McpxPreset` and the `./migrations` entry point.

### Folder collections

The `folders` option is gone and is refused at startup. A folder collection is exposed under
`collections` like any other collection.

On Payload 3, expose Payload's folder collection by its slug: `payload-folders`, or `folders.slug`
where the config sets one. Payload adds that collection only where a collection has
`folders: true`, so the plugin checks it in `onInit` and refuses the config where it is missing.

```ts
mcpxPlugin({
  collections: {
    docs: true, // has folders: true
    "payload-folders": true,
  },
});
```

On Payload 4, the collection with `folders: true` is the folder collection. Expose it by its own
slug.

```ts
mcpxPlugin({
  collections: {
    docs: true, // has createFolderField({ relationTo: "folders" })
    folders: true, // has folders: true
  },
});
```

2.x exposed folders read only wherever an exposed collection used them. Now a folder collection is
exposed only where it is listed, and it gets the same defaults as any collection, so `write`
follows `read`. Deleting a folder also deletes its subfolders with full access, so `delete` is
refused on a folder collection. On Payload 4 that covers every collection with `folders`, `tags`
or `hierarchy`.

| before                     | after                                          |
| -------------------------- | ---------------------------------------------- |
| folders read only          | `"payload-folders": { write: false }`          |
| `folders: { write: true }` | `"payload-folders": true`                      |
| `folders: false`           | remove it, and leave the folder collection out |

### Versions on Payload 4

Payload 4 keeps versions for every collection and global that does not set `versions: false`.
`listCapabilities` reports `versions: true` for them, and `findVersions` reaches them. Set
`versions: false` on an entity to keep its history out.

### Publishing

A publish without `locale`, and the first publish of a document, now cover every locale. Both are
refused while any locale has publish blockers, and the refusal lists them with their locale. 2.x
published and reported the blockers of the other locales afterwards. A publish with `locale` on a
document that was published before is unchanged. The result gains `publishedLocales`.

### Uploads

Payload 4 can store an upload under another name than the one sent. The plugin reports the name
Payload stores, so read `filename` from the document instead of assuming the name you sent.

### Payload auth strategies

MCP now authenticates only through Payload auth strategies, see
[Authentication](./security.md#authentication). A strategy that attaches auth with `withMcpxAuth`
is accepted as before. Cookie and JWT users still get 401. A request whose user carries attached
auth gets 403 from the connections collection, for every operation. See
[Capabilities from a Payload auth strategy](#capabilities-from-a-payload-auth-strategy).

### Capabilities follow Payload access

A connection's rights are narrowed per request to the user's Payload access: `read` needs `read`,
`write` and `publish` need `update`, and `delete` needs `delete`. A grant the user's access denies
outright no longer shows up in `tools/list` or `listCapabilities`. Access that answers with a
query keeps the grant.

### Explicit authentication

The MCP, upload and download endpoints run Payload's auth strategies again with `admin.autoLogin`
disabled, so a request without credentials is never treated as the autologin user.

### Secret rotation

On Payload 4, migrated 2.x keys are matched under every keyring secret, so a rotation to a new
`secret` with the old one in `previousSecrets` keeps them working. Payload 3 has no keyring.

## Upgrading to 2.0

### The `./admin` entrypoint

`@abinnovision/payloadcms-mcpx/client` is now `@abinnovision/payloadcms-mcpx/admin`, with no alias.
Change direct imports, then rerun `payload generate:importmap` and commit the result.

```ts
// before
import { McpxCapabilityMatrix } from "@abinnovision/payloadcms-mcpx/client";
// after
import { McpxCapabilityMatrix } from "@abinnovision/payloadcms-mcpx/admin";
```

### Entity options only take capabilities away

The config names the entities that are reachable and a key's checkboxes decide per key, so an
option now defaults to everything the entity supports. `write` is a boolean that defaults to
`true`, `publish` is a new boolean that defaults to `true` where the entity has drafts, and
`write: "draft"` and `write: "live"` are refused at startup. The `versions` option is gone and
is refused as an unknown option. Version history follows the key's read wherever the entity keeps
Payload `versions`. Without drafts, a write changes live content, as `write: "live"` did.

| before                        | after                           |
| ----------------------------- | ------------------------------- |
| `true`                        | `{ write: false }`              |
| `{ write: "draft" }`          | `{ publish: false }`            |
| `{ write: "live" }`           | `true`                          |
| `{ read: false, write: ... }` | `read: false` is unchanged      |
| `versions: true`              | remove it; history follows read |

Old versions follow `access.readVersions`, as they do in Payload's own API; see
[version history](./security.md#version-history).

Existing keys keep exactly what was ticked, so a key gains nothing from the wider ceiling until
someone ticks the new checkboxes. Entities that were read only now have write and publish
checkboxes on the key collection, so SQL database adapters need a migration for the new columns.
`false` as an entity value is refused, so remove the entry instead.

```ts
mcpxPlugin({
  collections: {
    pages: true,
    posts: { publish: false },
    tags: { write: false },
  },
});
```

### Custom tools: `McpxToolScope`

The slugs sit under `collections` and `globals`, and the locale settings under `localization`,
which is `null` when localization is off. `McpxScopeSlugs` types the slug groups.

```ts
// before
scope.readable;
scope.writableGlobals;
scope.locales;
scope.defaultLocale;
// after
scope.collections.readable;
scope.globals.writable;
scope.localization?.locales;
scope.localization?.defaultLocale;
```

### Custom tools: `PublishBlocker`

The type is no longer exported. A blocker is `{ path: string; message: string; field?: string }`.
Declare that shape where you need it.

### Custom tools: `mcpxReadRequest`

A read on `req` populates relations into every collection the user may read. Pass
`mcpxReadRequest(scope)` as `req` on reads to populate only into collections the key may read; see
[custom-tools.md](./custom-tools.md#reads). Keep `req` on writes.

### Relation filters

`findDocuments` refuses a `where` or `sort` that goes through a relation into a collection the key
cannot read, with a 400 error that names the path. Expose that collection with `read` and tick it
on the key, or filter on the relation's `id`.

### Hidden fields

`getDocument` and `findDocuments` no longer return fields with `admin.hidden`, and `findDocuments`
refuses a `where` or `sort` that names one. Drop `admin.hidden` from a field whose value clients
need. Custom tools are not filtered; see [security.md](./security.md#hidden-fields).

### `notApplied`

`patchDocument` computes `notApplied` from a read with the user's access, so a field the user cannot
read gives the same answer whatever value was sent. It is left out when the patch leaves the
document unreadable to the user.

### Batches

The calls in a JSON-RPC batch run one at a time, in order. Nothing to change unless a client
relied on calls overlapping.

### Tool descriptions

Tool descriptions and the server instructions are reworded. A client or test that matches their
text needs updating. The tools and their arguments are unchanged.

### Custom `auth.resolve`

A result that fails the resolver checks now gets a 401
and one logged error. Check that your resolver returns a user with `id` and `collection` and an
`apiKeyId`.
