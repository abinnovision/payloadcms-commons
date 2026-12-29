# Security

What a client can reach through the MCP endpoint, and where that falls short. Each known
limitation at the end names a workaround.

## Authentication

Every MCP request authenticates through a Payload auth strategy on the admin user collection
(`admin.user`, else the first auth collection). Payload runs `auth.strategies` before any endpoint
handler, and the MCP handler accepts these results:

1. **A strategy that attached MCP auth.** A strategy that returns its user through
   `withMcpxAuth(user, { principal, scopes, allow? })` hands that user and those scopes to the
   endpoint. See [Scopes from a Payload auth
   strategy](./integration.md#scopes-from-a-payload-auth-strategy).
2. **mcpx's own strategy, `mcpx`.** It resolves OAuth access tokens to their connection. See [OAuth](#oauth).
3. **A Payload API key.** With `auth.useAPIKey` on the admin user collection, a request with
   `Authorization: <slug> API-Key <key>` resolves to its user through Payload's own strategy. The
   handler looks up that user's `apiKey` connection. Saving the user with a key creates it with
   the `read` scope, inside the save's transaction; a key saved before that existed gets it on first use.
   Neither path re-creates a trashed row. A key of another collection, or a user without a live
   connection, gets 401.

Anything else gets HTTP 401. Cookies, admin sessions and JWTs alone get nothing: a user resolved
from them carries no attached auth and no API key strategy.

The MCP endpoint and the upload and download endpoints run Payload's auth strategies again
themselves, with `admin.autoLogin` disabled, and replace the user Payload resolved before the
handler ran. A request without credentials therefore never acts as the autologin user. Until
Payload lets an endpoint skip its own auth pass, the strategies run twice on these endpoints.

### The credential boundary

OAuth tokens are never credentials for Payload itself. The `mcpx` strategy answers
only for the `Headers` object that the MCP handler created and marked in a closure-held `WeakSet`.
Any other caller, such as `/api/users/me`, a REST read, GraphQL or the admin, gets no user from it,
whatever the token. If Payload ever passed a copy of the headers, the strategy would fail closed.

A Payload API key keeps its normal power on REST and GraphQL: that is Payload's feature and is
off until the host sets `useAPIKey`. On MCP it reaches only what its connection's scopes allow.
It never acts as an admin session. A request authenticated by a native key (`_strategy: "api-key"`)
is refused in two places:

- the connections collection: it cannot read, edit, trash or restore rows, so it cannot raise its
  own scopes;
- OAuth consent: it cannot approve a client.

The CSRF and same-origin checks of the consent endpoints are unchanged.

Any other strategy on the admin user collection counts as an owner session, as a login does. Every
non-interactive strategy there, such as a service token or a JWT from another system, must return
its user through `withMcpxAuth`. Otherwise its credential can manage that user's connections and
approve OAuth clients.

The attached auth is a property keyed by `Symbol.for("@abinnovision/payloadcms-mcpx/auth")`. A
database row or a JSON body cannot carry a symbol key, so stored data and request bodies cannot
forge it; only server code such as a strategy can set it. A strategy that sets `req.user` already
acts as that user everywhere in Payload, and the plugin config caps the scopes it attaches,
so the plugin accepts it from any strategy. A
principal must match `^[a-z][a-z0-9-]*:[A-Za-z0-9_-]+$` and cannot use the `connection:` prefix.
Malformed attached auth (a user outside the admin user collection, a bad principal, or
scopes that name no known scope, or an `allow` that lists a slug mcpx does not expose) is logged as an error on every request and treated as
absent: the request then falls through to the other sources and gets 401 unless they accept it.

Payload API key lookups are Payload's own, and on Payload 4 cover every keyring secret. Connection
checks refuse a connection that is trashed, expired or holds no known scope, and a user who was
deleted, is unverified (`_verified: false`) or is locked out (`lockUntil` in the future). A strategy
makes the same checks itself, as part of deciding who the request is. Grant ids are hashed under
the active secret only: they live at most 5 minutes, so those issued just before a rotation are
refused after it and the client asks again.

The connections collection is not an auth collection, so a connection never authenticates
Payload's REST or GraphQL API. A request whose user carries attached MCP auth, or that came
through the MCP endpoint, cannot create, read, update or delete connections. A strategy's
credential cannot turn into a long-lived connection, and a custom tool cannot create or read
connections over MCP.

## Connections

A connection is one row of `mcpx-connections`: the user, the source (`oauth` or `apiKey`) and its granted scopes, stored as a space-separated string. Users read and update only their own rows. Nobody creates one
through the API: consent, saving a user with a native key, and a first native-key request do, on
the server.

- **A row is a record of consent and scope.** For a native key, deleting the row is not a security
  revocation. The row moves to Payload's trash and MCP refuses the key, but the key still works on
  Payload's REST and GraphQL API, and its owner can regenerate it at any time. To revoke a leaked
  key, regenerate or disable it in Payload (clear `enableAPIKey` or regenerate in the user's
  document).
- **Native-key rows can only be trashed.** An `apiKey` row is never permanently
  deleted by its owner, so its slot is never forgotten and the key is not re-created at `read` by
  the next request. Restoring a native-key row resets it to `read`. OAuth rows can be deleted
  permanently, and trashing one clears its tokens.
- **One native-key connection per user**, because Payload allows one key per user. A headless
  client therefore means a user.
- **Service accounts own their row.** Only the user the connection acts as can edit it, and a
  native key cannot. A service user that connects with a key needs a password: sign in as that user
  and manage its connection in the admin panel.
- **Concurrent first requests** create one row. A request that loses the race reads the winner's
  row, trashed ones included. Saving a user with a key creates the row only when the slot has
  none, trashed ones included, so a revoked key stays revoked.
- **User deletion** removes the user's connections first, trashed ones included.
- **The join field** `mcpxConnections` on the user lists the untrashed rows only.
- **Scopes are names.** A row stores the scope names as text. A name the config no longer
  declares is dropped, and a row left with no known scope is refused with 401 and one warning,
  never a wider grant.

Anyone signed in can raise their own connections to any scope the server offers, `delete`
included. Scopes are not capped per user; rules cap their effect. The user's Payload access and
config or tool `access` rules that read `req.user` cap what each tool does, while consent still
offers and stores the grant. Entities and tools without such a rule stay open to it. See
[Scopes and access](#scopes-and-access).

### Who can manage connections

A connection's owner manages it, and the plugin has no option to change that in 3.0. Admins
cannot see or trash another user's connections in the admin panel. Leave `useAPIKey` off to keep
headless keys away from MCP. To cut a user off:

- lock or delete the user, which refuses every connection that acts as them;
- disable or regenerate their Payload API key, which stops their native-key connection;
- or trash their rows from server code through the local API with `overrideAccess: true`.

## OAuth

OAuth is on by default where `serverURL` and the database KV are present. A signed-in admin user
approves an MCP client on the consent view. Each approval creates an `oauth` connection that acts
as that user, with the scopes ticked on the view. Setup is in
[integration.md](./integration.md#oauth).

- **Public endpoints.** Turning OAuth on adds endpoints that need no authentication: the metadata
  documents, `register`, `authorize`, `token`, `revoke`, `jwks` and `decide`. Registration
  stores nothing, since client data is sealed into the `client_id`, and a row is written only
  after a signed-in user consents. Set `oauth: false` to keep them off.

- **Tokens.** Access and refresh tokens are opaque, prefixed with the connection id, and stored
  only as SHA-256 hashes on the connection. They authenticate the MCP endpoint and nothing else:
  the connections collection is not an auth collection and the `mcpx` strategy answers only to
  the MCP handler, so they never reach Payload's REST or GraphQL API. Only the plugin's own token
  writes change the token fields; every Payload update drops them, and trashing or restoring a
  row clears them.
- **Revocation.** Deleting an OAuth connection revokes it at once and leaves no row. Trashing it
  does too, and a restore does not bring the old tokens back. A connection the plugin deletes for
  refresh token reuse leaves a warning in the log. A client can revoke its own tokens at the
  advertised revocation endpoint, which trashes the connection when the token is its current
  access or refresh token; anything else is ignored. The purge of expired connections touches only
  `oauth` rows, so it never deletes a native-key row.
- **Refresh token reuse.** Each refresh token works once. Presenting a used or outdated refresh
  token deletes the connection, so a stolen token and the client it came from both lose access.
  Two parallel refreshes by the same client count as reuse and delete the connection too.
- **Secret rotation.** The OAuth state is sealed with `oauth.secret`, by default derived from the
  Payload `secret`. Changing `oauth.secret`, or the Payload `secret` while `oauth.secret` is unset,
  disconnects every OAuth client: pending consents and refresh tokens no longer open, and clients
  have to connect again. Set `oauth.secret` to rotate the Payload secret without disconnecting
  clients.
- **Login.** The consent view and the login are the admin's. A user signed in through another
  collection, or whose request carries MCP auth from a strategy, is signed out there. A client on
  another site always asks for the login again, because Payload drops its cookie on the
  cross-site `/authorize` request.
- **The consent view.** A form submitted inside a frame is refused (`Sec-Fetch-Dest`), Payload's
  `SameSite: Lax` cookie keeps a cross-site frame signed out, and the view renders its form only
  once it knows it is not framed. The plugin cannot set headers on an admin view; the
  `X-Frame-Options` and `frame-ancestors` headers in
  [integration.md](./integration.md#optional-framing-headers) add a layer. Do not add a CSP
  `form-action` to the admin, since it blocks the redirect back to the client, and do not set
  `Referrer-Policy: no-referrer`, since the consent form then sends `Origin: null`, loses its
  cookie and every consent fails.

### Client ID Metadata Documents

A client may use an https URL as its `client_id`. The plugin fetches that document at
`/authorize`, for signed-in users only, so any site can make a signed-in browser trigger a fetch.
The fetch:

- connects only to public unicast addresses. Every address DNS returns is checked, and a host that
  resolves to a loopback, private, link-local, unspecified or IPv4-mapped private address is
  refused, as is such an address written as the host;
- follows no redirects;
- is limited to 60 fetches a minute per Payload instance, across all hosts. A flood can delay
  legitimate metadata clients for up to a minute;
- goes only to the hosts in `oauth.clientMetadataHosts`, when set.

The consent view marks the client name as unverified and shows the metadata host and the redirect
host. Clients that register through `/register` are unaffected by the limit.

## Scopes and access

A connection holds scopes: `read`, `write`, `publish`, an opt-in `delete`, and the app scopes the
config declares. `publish` implies `write`, `write` and `delete` imply `read`. An OAuth connection
gets the scopes the user ticked on the consent view, a native key starts at `read`, and a strategy
or `createMcpxClient` caller names them in code. The connection row is the source of truth, so an
edit applies on the client's next request.

The config's `collections.<slug>.access` narrows each operation on top of the scopes. It never
widens: a scope and the entity's own Payload access must allow an operation as well. Auth
collections cannot be exposed at all, since their documents carry credentials.

mcpx enforces this through the `access` of each exposed collection and global. On an MCP request
the wrapped access first requires the scope for the operation (`read`, `write` for create and
update, `publish`, `delete`), then the entity's own access, then the config's rule; two `Where`
results are joined with `and`. Off MCP the entity's own access applies unchanged. The scopes and
the optional server-side `allow` cap every Local API call that carries the MCP `req` and sets
`overrideAccess: false`, on the collections and globals mcpx exposes. They do not cap a call with
`overrideAccess: true`, a call on a fresh `req`, or an entity mcpx does not expose. Custom tools,
actions and upstreams own those cases; see [Custom tools](#custom-tools).

`tools/list` and `listCapabilities` follow the same checks, so a client sees only what it may do.
Access that answers with a query counts as allowed, because the tools run with
`overrideAccess: false` and the query applies then.

Without `collections`, the plugin exposes every non-hidden, non-auth collection and every global,
with the `read`, `write` and `publish` scopes working and `delete` off. Read the config as a
ceiling: with the default it is wide, so set `collections` to an allow-list where that is too much.
Where an entity has no drafts, `write` changes live content. `access.publish: false` keeps writes
as drafts on an entity with drafts. Plugins with `order` above 100 add collections after mcpx has
run, and those are not exposed.

Scopes depend on each other because a write-only client would still learn document contents: the
`test` patch operation answers whether a value matches, errors reveal structure, and the publish
checks re-read the document. That is why `write` and `delete` imply `read`, and why the config
refuses `access.read: false` together with a declared `create`, `update` or `delete`.

A connection row that holds no scope this server knows is refused with 401 and one warning in the
log, never a wider grant. A scope name the server no longer declares is dropped from the row's
effective scopes. A server-side `allow` limits a request to the listed collections and globals; a
slug it does not list is denied in both namespaces, and an unset list counts as empty. OAuth never
sets it. `allow` does not limit standalone custom tools or upstreams, so gate them with app scopes
(`access: ({ req }) => hasScope(req, "crm")`).

Per-entity and per-user policies are `Access` functions, with no extra option:

- An app scope as an entity's rule grants that entity by scope:
  `customers: { access: { read: crm, update: crm } }` with `crm = ({ req }) => hasScope(req, "crm")`.
  Without `crm` the slug is not listed and every call is denied.
- A rule that reads `req.user`, such as `publish: ({ req }) => req.user?.role === "editor"`, caps
  what a scope does for that user. A publish rule that depends on `id` or `data` sees neither while
  the tools are listed, so the listing can show a slug whose publish the call then refuses.

## Access control

A connection acts as its user. Tool calls run with `req.user` set to that user, and the builtin
tools pass `overrideAccess: false` on the reads and writes they make for the client, so the
collections' access control applies to them.

### Relationship population

Read tools populate relations only into collections the connection can read. A relation into any
other collection comes back as its id, as at depth 0, whatever `depth` the client asks for. This
holds for relationship and upload fields, joins and rich text nodes. A virtual field that resolves
through such a relation has nothing to resolve from, because the loader returns only the id, so it
comes back without a value.

### Queries through relations

`findDocuments` refuses a `where` or `sort` path that goes through a relationship, upload or join
field into a collection the connection cannot read, with a 400 error that names the path. This
covers the `__` form of a path, `and` and `or` clauses at any depth, comma separated sort fields,
and a `virtual` field whose path resolves through such a relation. Naming the relation field itself,
its `id` (a join's too), or a polymorphic relation's `value` and `relationTo` is allowed, and so is
a path through a collection the connection can read; see [known limitations](#known-limitations). A
path that matches no field is left to Payload.

### Hidden fields

`getDocument` and `findDocuments` leave out fields with `admin.hidden`, as `describeSchema` does.
This holds in groups, tabs, array rows, the rows of a `blocks` field, populated relationship, upload
and join documents, and the body of a version read by `versionId` or `diffFrom`. A virtual field is
judged by its own `admin.hidden`, not by the field it points at, for read output. `findDocuments`
also refuses a `where` or `sort` that names a hidden field, or a virtual field that points at one,
with the same 400 error as a path through an unreadable relation. The fields Payload adds to an
upload collection (`url`, `filename`, `sizes` and the rest) are returned, and the `id` of array and
block rows stays. For what this does not cover, see [known limitations](#known-limitations).

### Version history

Version history has no switch of its own. It follows the connection's read wherever the entity keeps
Payload `versions`. For any other slug the slug is missing from `findVersions` (the tool is not
registered at all when the connection reaches no entity with history) and `getDocument` refuses
`versionId` and `diffFrom`. The tools read the document with the connection's access first. Old
versions are then governed by the collection's `access.readVersions`. Payload 3 defaults it to any
logged-in user, so a `read` rule that depends on document content does not apply to old versions and
a document that passes it exposes older states it would have excluded. Payload 4 defaults it to the
collection's `read` access, so under a filtered `read` those older states stay hidden. This is
Payload behaviour: the same user reaches those versions through the REST and GraphQL APIs and the
admin.

Where `read` filters on content, give `readVersions` a filter on the version fields that matches
the `read` filter:

```ts
const published: CollectionConfig = {
  slug: "bulletins",
  versions: true,
  access: {
    read: () => ({ visibility: { equals: "public" } }),
    // Version fields sit under `version`.
    readVersions: () => ({ "version.visibility": { equals: "public" } }),
  },
  fields: [/* ... */],
};
```

### Privileged reads

Some reads run with full access, because they answer a question about the whole document:

- After `patchDocument`, `createDocument`, `duplicateDocument` and `publishDocument` write, the
  tool re-reads the saved draft with `overrideAccess: true` and hidden fields included.
- `patchDocument` computes `notApplied` from a second read with the connection's access, not from
  that read, so a field the user cannot read gives the same answer whatever value was sent. When the
  patch leaves the document unreadable to the user, that read fails and `notApplied` is left out.
- `patchDocument`, `createDocument`, `duplicateDocument` and `validateDocument` run Payload's field
  validation over that read with `overrideAccess: true` to collect publish blockers.
  `validateDocument` first reads the document with the connection's access and fails if the user
  cannot see it.
- The publish-blocker check runs the fields' `beforeValidate` and `beforeChange` hooks, including
  on `validateDocument`, which saves nothing. It runs once per locale on `validateDocument` without
  `locale` and once per other locale on `publishDocument`.

What these reads return to the client: the document id (or the global's slug), `status`,
`updatedAt`, each publish blocker's message, pointer and field label, and the `notApplied`
pointers. Field values are not returned. A blocker can name a field the user cannot read, and a
custom `validate` function's message is passed on as written.

The connection and user lookups during authentication also run with full access. They return
nothing to the client beyond accepting or refusing the request.

## Limits

These limits are fixed, not configurable, and checked after authentication:

| Limit                                       | Refusal                          |
| ------------------------------------------- | -------------------------------- |
| Request body over 4 MB                      | HTTP 413, JSON-RPC code `-32000` |
| More than 10 messages in a JSON-RPC batch   | HTTP 400, JSON-RPC code `-32600` |
| More than 500 operations in `patchDocument` | tool error, nothing is written   |
| More than 400 paths in `describeSchema`     | tool error                       |

A body that declares a larger `Content-Length` is refused unread. A body without one is read
until it passes 4 MB and then refused. `limits.maxLimit` and `limits.maxDepth` cap `limit` and
`depth` on the read tools. The tool handlers of a JSON-RPC batch run one at a time, each in its own
transaction.

## Input checks

A pointer with a segment named `__proto__`, `constructor` or `prototype` is refused, in
`patchDocument` operations (`path` and `from`) and in `getDocument`'s `path`. A
`createDocument` seed holding a `__proto__` key creates the document without that key.

A public Payload `APIError` reaches the client with its message and status, and a
`ValidationError` with its field errors. Any other error is reported as "Internal error" without
detail and logged on the server.

## The draft guard

The plugin installs hooks on every collection and global, exposed or not. For any create or
update carrying the MCP request marker, a `beforeOperation` hook forces a draft save and strips
the arguments that could publish or bypass it (`_status` and `deletedAt` in the data, `where`,
the publish, unpublish and selected locale arguments, `duplicateFromID`,
`overwriteExistingFiles`), and turns off `autosave`, `overrideLock` and `trash`. On every entity
with drafts, a `beforeChange` hook refuses a write that would still not save a draft, which also
catches `restoreVersion`. `publishDocument` is the only write that may publish.

A marked publish keeps `publishAllLocales` and `publishSpecificLocale`, which `publishDocument`
sets for an all-locales and a single-locale publish. Payload 3 applies `publishSpecificLocale`
before `beforeOperation`; the guard still refuses a global write that did not ask for a draft
save, and the `beforeChange` refusal keeps the status a draft.

A marked trash move from `deleteDocument` keeps `deletedAt` and is not saved as a draft, since a
draft save would leave the document itself, which carries `deletedAt`, unchanged. As the admin's
own move to trash, it writes the latest version to the document; the trashed document is not
public either way.

A marked duplicate from `duplicateDocument` keeps `duplicateFromID` and is saved as a draft like
any other create.

The guard does not cover:

- deletes;
- files: the Local API moves `file` and `filePath` onto the request before the hook runs;
- direct `payload.db` access;
- collections and globals without drafts, where a write changes the live document;
- writes that do not carry the MCP `req`, since the marker travels on it.

## Uploads

A `createDocument` or `patchDocument` call with `file` writes nothing. It runs every check the
call runs, stores the call as a grant in Payload's KV and returns an `upload`: a URL, the method
`PUT` and the headers to send. The PUT to `{routes.api}{endpoint.path}/upload`, with the file as
its body, claims the grant and runs the same call again with the bytes attached. Its response body
is the result of that call, with HTTP 200 on success, 409 for a stale, locked or conflicting document, 403 for
a refused grant and 422 for other problems.

The grant id in `x-mcpx-grant` is a bearer for a connection's grant. Whoever holds it can complete
that one call, as that connection, for 5 minutes, and only once. A grant issued through a Payload
auth strategy also needs the strategy's credential: the PUT or GET must authenticate through the
strategy as the same principal and user, or it is refused and the grant stays claimable. Keep it out
of shared transcripts. The plugin never logs it, but APM tools may record custom headers. Do not add
`x-mcpx-grant` to `cors.headers`, so a page on another origin cannot send it.

- The KV holds the HMAC of the grant id under the Payload secret, never the id itself. A row
  written there by other code or straight to the database cannot be claimed without the secret.
- The claim is a unique-key insert that no rollback undoes, so of two PUTs with one id exactly one
  runs. A failed PUT uses the grant up, and the client calls the tool again.
- The PUT reloads the connection and refuses it when it was trashed, expired or lost the scope
  since, or its user is locked out or unverified. It always acts as the connection's user, whatever
  cookie the request carries. For a strategy's grant it acts as the user the strategy resolved on
  the PUT, with the scopes attached then. `?locale` and `?uploadEdits` on the URL are ignored,
  so the locale is the one of the tool call.
- The body must have exactly the size the call declared. The request's `Content-Type` is ignored:
  the file carries the declared `mimeType`, which must match the accepted types.
- A patch is pinned to the `updatedAt` it was checked against. A change in between refuses the
  PUT as stale.
- A connection or strategy principal may have 10 grants waiting at a time.

A `getDocument` call with `download: true` stores a grant of the same kind for the document it read,
with the same lifetime, single use and per-principal limit. The GET to
`{routes.api}{endpoint.path}/file` claims it. A connection's grant reloads the connection as the PUT
does; a strategy's grant needs the same principal's strategy auth on the GET, else it is refused
with 403 and stays claimable. The GET then checks that the client still reads the collection and
reloads the document as its user. It hands the request to the collection's own `/file/:filename`
endpoint, so Payload's `access.read`, storage handlers and `upload.modifyResponseHeaders` apply as
for any request of that user. A document the user can no longer read is refused with 403. A grant
sent to the other endpoint, a download grant to the PUT or an upload grant to the GET, is refused
with 403 and stays claimable at its own endpoint. A storage adapter with
`disablePayloadAccessControl` serves its files itself, so this endpoint and Payload's file access do
not apply to them.

`patchDocument` and `createDocument` drop `?uploadEdits` from the MCP request's query, so only a
validated focal point reaches Payload's upload edits, never a crop or resize from the URL.

A `getDocument` call with `image: true` reads the file within the call, through the same
`/file/:filename` endpoint as the connection's user, so it needs no grant and no KV adapter.
It scales a copy in memory and never stores it. On Payload 4, a file request that carries a
`prefix` goes through the transformers' request handling, so a transformer other than Payload's
sharp one may act on it.

Uploads and downloads need all of the following, and no tool offers `file` or `download`
otherwise. The file types apply to uploads only:

- `upload.mimeTypes` on the collection, or the `mimeTypes` option. Payload checks the file content
  only against `upload.mimeTypes`; without it any type is stored, HTML and SVG included. Under the
  `mimeTypes` option, mcpx checks that the content is of the declared type itself.
- Payload's database KV adapter, the default. The claim relies on its unique `key`.

Serve uploaded files so a browser does not run them: set `upload.modifyResponseHeaders` to add
`Content-Disposition: attachment` and `Content-Security-Policy: sandbox`, and set the same
headers on the bucket or CDN when files live in cloud storage.

Set `serverURL` in production. Without it, the handoff URL is built from the origin of the MCP
request, which comes from its `Host` or forwarded headers.

A file may be up to 25 MB, or `upload.limits.fileSize` when that is smaller. The body is buffered
in memory. A host with a smaller body limit, such as Vercel at about 4.5 MB, caps uploads at that.

Payload deletes the old file of a replace before it validates the document, and deletes it even
for a draft unless the latest version is published. Two refusals guard against losing a file
that is still in use:

- A replace is refused while the latest draft still uses the published file, for example after an
  alt-only edit. Publish or discard that draft first.
- Where Payload validates the write (no drafts, or `drafts.validate`), the document with the
  patches applied is validated before the call returns its `upload`, and refused if it fails.
  That check skips fields a client cannot write, such as `admin.hidden` fields a hook fills from
  the file. The upload itself is validated by Payload with all hooks and the file.

## Deletes

Deletes run without human approval. `deleteDocument` deletes as soon as it is called, so what
limits it is the connection's `delete` scope, the config's `access.delete`, Payload's access
control, and trash where the collection enables it.

- It checks the `read` and `delete` scopes, reads the document as the acting user, and
  checks `access.delete` (and `access.update` for a trash move), the trash state and
  `expectedUpdatedAt`, all in one transaction with the delete.
- On a collection with `trash: true` the delete moves the document to trash, which its owner can
  restore in the admin panel. A document already in trash is refused, so the plugin never empties
  trash. Without trash the document is deleted permanently with its file. Payload's
  `beforeDelete` and `afterDelete` hooks run as usual.
- Deletes need no KV adapter.
- Set `trash: true` on every collection exposed with `access.delete`, and tick the `delete` scope
  only for clients you would let delete without asking.

## Custom tools

Custom tools are trusted code. A handler receives the raw request with `req.user` set to the
connection's user. Payload's Local API skips access control by default, so the tool must pass
`overrideAccess: false` and `req` to every call. A read that passes `mcpxReadRequest(env)` is
held to the population bound; a read on the plain `req` populates relations into any collection
the user's access allows.

The scope cap reaches only Local API calls that carry the MCP `req` with `overrideAccess: false`
on exposed entities. A tool that calls with `overrideAccess: true`, builds a fresh `req`, touches
an entity mcpx does not expose, or reaches an outside system is not capped, and must check scopes
itself with `access` or `hasScope`. A standalone tool without `access` does not start. A negative
check such as `!hasScope(req, "x")` is only sound for OAuth app scopes: a strategy or
`createMcpxClient` caller that never lists the scope passes it.

Custom authentication is a Payload auth strategy. Do not trust `req.user` in a tool unless
`strategyAuthOf(req.user)` says it carries attached MCP auth: Payload sets it from cookies before
the handler runs, and the handler replaces it with the user the connection or strategy resolved.

## Upstream tools

[Upstream tools](./upstreams.md) are custom tools, and `headers`, `call` and the allowlist are
trusted code. The upstream URL comes from the config only; URLs inside results are data and are
never fetched. Credentials come from `headers(req)`: client request headers are never forwarded,
and header values with CR or LF are refused. Prefer per-user upstream keys over a shared admin
key. Upstream content is untrusted data, like document content, and may carry prompt injection.
An allowlisted tool that itself calls other tools or servers exposes everything it reaches.

`omit` and the strict argument check cover top-level arguments only, so nested fields that matter
for identity or scope must be checked in `call`. An upstream's `access` is required and gates all of its tools, so
grant it through an app scope and keep it off the built-in ones.

Tool descriptions and schemas are listed from the upstream at runtime with the credentials of the
request that triggers the listing, and shared with every connection until the cache expires. They
are upstream content too, and the listing must not differ by user.

## Actions

An action is an annotated Payload endpoint that `runAction` calls, see [actions.md](./actions.md).
`requires` (and `access`) gate entry only. Inside, the handler acts with whatever access its own Local API calls request: other collections, deletes
and external calls. Payload 3's Local API skips access checks unless `overrideAccess: false` is
passed, so pass `req` and `overrideAccess: false`. The draft guard forces drafts for writes that
pass `req` on entities with drafts enabled; on entities without drafts, writes go live. Deletes are
not guarded.

Once `actions: true` is set, existing scopes cover actions without a new consent: a connection
with the `write` scope reaches every `posts` action whose `requires` is `update` (the default)
and that `posts`' `update` access allows. Annotate only endpoints you would hand to that user over
REST.

## Change sets

The `propose` scope is the review boundary: a connection with `read` and `propose` has no write
tool, so a prompt injected through its input can only produce a proposal. The flow is in
[changes.md](./changes.md).

- Proposals are checked as the proposer, including row-level Payload access. A set the proposer
  could not write is refused.
- While mcpx validates, describes or applies a set, `propose` also grants `write` and `delete`.
  This holds only on the fresh request mcpx builds for that step, never on the tool call's own
  request. Host access rules and hooks that read `hasScope(req, "write")` see `true` there; tell
  these requests apart with `req.context.mcpx.change.phase`.
- On apply, `req.user` is the approver and `req.context.mcpx.principal` the proposer. Hooks that
  stamp `req.user`, such as "updated by", record the approver.
- A proposing connection is checked again at apply. Once its row is trashed, deleted, purged as an
  expired or unused OAuth connection, deleted for refresh token reuse (two parallel refreshes
  included) or removed with its user, its pending sets fail `forbidden`. Restoring a trashed row
  before the purge makes them apply again while it holds `propose`; a restored native-key row
  starts at `read`. A strategy principal and a local client fall back to
  the scopes stored in the set, so revoked authority is not detected for them; the person
  approving is the safety net there.
- mcpx keeps no copy of a set. Apply trusts the `origin` of the set it is given, so the store your
  `onPropose` writes to is part of the trust boundary, and its raw sets may hold values a reviewer
  cannot read.
- A public `APIError` that `onPropose` throws reaches the proposing agent with its message, except a
  `ValidationError`. Keep anything the agent may not see out of that message.

## Known limitations

- `findDocuments` lets a `where` or `sort` go through a relation into a collection the connection
  can read. That query is plain Payload behaviour: it is not subject to the related collection's
  row-level `read` rule, and Payload checks only field-level `read` access on the path. Set
  field-level `read` access on fields of the related collection that must not be tested.
- Rich text is not walked, so fields of block nodes and documents populated in nodes keep their
  `admin.hidden` fields. Set `hidden` or field-level `read` access on values that must not reach
  clients.
- Where an entity keeps Payload `versions`, old versions are governed by the collection's
  `access.readVersions`, not by its `read` rule. Payload 3 lets any logged-in user through by
  default. Payload 4 inherits the collection's `read` access. See
  [Version history](#version-history) for a `readVersions` filter.
- `admin.hidden` set on a row, collapsible, unnamed group or tab is not applied to the fields
  inside it, in the schema or in reads; set it on the fields themselves.
- Custom tools are not stripped of `admin.hidden` fields, with `req` or `mcpxReadRequest(env)`.
  A tool that must withhold them filters its own output.
