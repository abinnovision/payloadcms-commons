# Change sets

An agent that reads untrusted input, such as an email, should not write on
its own. With change sets it proposes a batch of writes, a person reviews it,
and mcpx applies it once approved. mcpx owns the protocol, the checks, the
description and the apply. Your app owns storage, review state, UI and
notifications.

## Setup

```ts
mcpxPlugin({
  changes: {
    // Receives each valid set and returns the id it is stored under.
    onPropose: async (changeSet, { req }) => {
      const task = await req.payload.create({
        collection: "review-tasks",
        data: { title: changeSet.title, changeSet, status: "pending" },
        req,
      });

      return { id: String(task.id) };
    },
  },
});
```

`changes` adds the `propose` scope and the `proposeChanges` tool. It needs
Payload's database KV, which holds the apply claim; startup fails without it.
Return an id that is unique per proposal, never an email id.

To refuse a set, throw a public Payload `APIError`. The agent gets its message
and can propose again:

```ts
throw new APIError("This email is already handled.", 409);
```

An `APIError` is public unless its status is 500, which is the default; pass
`isPublic` as the fourth argument to decide it yourself. Any other error, and a
`ValidationError`, reaches the agent as "could not be submitted for review".
Every error is logged. `dryRun` does not call `onPropose`, so a set it reports
as valid may still be refused.

`propose` implies `read`. A connection with `read` and `propose` sees
`proposeChanges` and no write tool, so it cannot write directly. `write`
alone does not show `proposeChanges`.

## In-process agent

```ts
import {
  applyChangeSet,
  describeChangeSet,
  parseChangeSet,
} from "@abinnovision/payloadcms-mcpx/changes";
import { createMcpxClient } from "@abinnovision/payloadcms-mcpx/local";

const client = await createMcpxClient(payload, {
  user: agentUser,
  scopes: ["read", "propose"],
  // Replaces the plugin's sink for this client.
  onPropose: async (changeSet) => ({
    id: await createReviewTask(email, changeSet),
  }),
  // Stamped on the set as origin.context.
  context: { emailId: email.id },
});

// The agent loop calls proposeChanges. Nothing is written yet.

// Review: describe as the reviewer, so hidden values and staleness are current.
// Throws where the stored value is not a change set.
const changeSet = parseChangeSet(task.changeSet);
const description = await describeChangeSet(payload, {
  changeSet,
  user: reviewer,
});

// Approve: runs once per id, in one transaction where possible.
const result = await applyChangeSet(payload, {
  id: task.id,
  changeSet,
  user: approver,
});
// result.status: "applied" | "failed" (see "Applying a set") | "alreadyClaimed" (nothing ran)
```

App code without an agent can call `proposeChangeSet(payload, { user, scopes,
input })`, which validates and returns the set without calling a sink.
Rejecting is your own state; there is no reject call.

## The tool

```json
{
  "title": "Tag the Spring launch post as press and fix its title",
  "rationale": "The editor wrote that the post was picked up by the press.",
  "source": { "kind": "email", "ref": "<a1b2@mail.example.com>" },
  "operations": [
    {
      "tool": "createDocument",
      "summary": "Create the tag press.",
      "args": {
        "collection": "tags",
        "locale": "en",
        "data": { "name": "press" }
      }
    },
    {
      "tool": "patchDocument",
      "summary": "Fix the title and add the new tag.",
      "args": {
        "collection": "posts",
        "id": 12,
        "locale": "en",
        "patches": [
          { "op": "replace", "path": "/title", "value": "Spring launch" },
          { "op": "replace", "path": "/tags", "value": [{ "$ref": "#0/id" }] }
        ]
      }
    }
  ]
}
```

Each operation is a call of `patchDocument`, `createDocument`,
`deleteDocument` or `runAction` with that tool's arguments.
`{"$ref":"#0/id"}` stands for the id an earlier create makes. The result is
`{ status: "pendingReview", changeSetId, title }`. `dryRun: true` returns the
description instead and calls no sink.

Propose checks each op in memory as the proposer: the tool's schema, the
document, and Payload access including row-level rules. It writes nothing and
fires no hooks. It pins every existing document to its `updatedAt`, so a
document edited before approval fails the apply as `stale`.

Refused at propose: two ops on one document, a `$ref` that does not point at
an earlier create, files, creates in upload collections, focal point changes,
`publishDocument`, `duplicateDocument` and custom tools, `runAction` next to
another op, and more than one op on a database without transactions.

## Describing a set

`describeChangeSet` returns schema-derived facts first and the agent's text
apart:

```json
{
  "title": "Create Tag; update Post #12",
  "operations": [
    {
      "kind": "create",
      "entity": { "kind": "collection", "slug": "tags", "label": "Tag" },
      "document": {},
      "changes": [
        {
          "pointer": "/name",
          "field": "Name",
          "kind": "set",
          "after": { "text": "press" }
        }
      ],
      "agentSummary": "Create the tag press."
    },
    {
      "kind": "update",
      "entity": { "kind": "collection", "slug": "posts", "label": "Post" },
      "document": {
        "id": 12,
        "adminUrl": "https://cms.example.com/admin/collections/posts/12?locale=en"
      },
      "changes": [
        {
          "pointer": "/title",
          "field": "Title",
          "kind": "changed",
          "before": { "text": "Sprng launch" },
          "after": { "text": "Spring launch" }
        },
        {
          "pointer": "/tags/0",
          "field": "Tags",
          "kind": "added",
          "after": { "text": "new Tag from operation 1" }
        }
      ],
      "agentSummary": "Fix the title and add the new tag."
    }
  ],
  "warnings": ["Operation 1 changes Tag live: it has no drafts."],
  "agent": {
    "untrusted": true,
    "title": "Tag the Spring launch post as press and fix its title"
  }
}
```

Render the deterministic `title` and `changes` first. Show the agent's text
in a separate block labelled "The agent says", as plain text, never markdown
or HTML, with `source.url` as text. Values the reviewer may not read come as
`{ "hidden": true }`.

## Applying a set

`applyChangeSet` claims the id once in the KV, then runs every op through its
tool's handler on one request, in one transaction where the database has them.
`req.user` is the approver, so Payload access is the approver's; `req.context.mcpx` carries the
proposer's principal and scopes, so connection rules still apply.
`req.context.mcpx.change.phase` is `"propose"`, `"describe"` or `"apply"` on
those requests, where `propose` also grants `write` and `delete`. `publish`
is never added, and entity config still caps every op. Writes land as drafts
where the entity has drafts.

An applied `runAction` carries the action's JSON answer as `result`, up to
1 MB. Save it at once if you need it, for example to undo the action: mcpx
keeps no copy, and a second apply returns only `alreadyClaimed`. The action ran
as the approver, so the answer may hold values the proposer cannot read.

A proposing connection is checked again: without `propose`, or once its row
is gone, the apply fails `forbidden`. A row is gone when it is trashed or
deleted, purged as an expired or unused OAuth connection, deleted for refresh
token reuse (two parallel refreshes count), or removed with its user. The
agent has to propose again. Restoring a trashed row before the purge makes its
pending sets apply again while it holds `propose`; a restored native-key row
starts at `read`. A strategy principal or a local client falls back to
the scopes stored in the set.

The claim is taken before the set is parsed or checked, so a malformed,
forbidden or stale apply uses up its id as well. Claims are never swept.

On failure the claim stays and the writes in the set's transaction are rolled
back. Three things may remain, so check the target before proposing again for a
new id:

- what an action did, since it commits on its own
- a single write on a database without transactions, such as Payload's default
  SQLite setup, when a later step fails
- writes outside the transaction: by a hook that does not pass `req`, or after
  the database lost it (`transactionLost`)

Apply also refuses focal point changes and a document `runAction` without
the `base` that propose captured. The transaction is checked after every op, so a rollback Payload made
behind a successful result fails the set as `transactionLost`.

## Limits

- Multi-op sets need a database with transactions. `runAction` commits on its
  own, so it is only allowed as the single op of a set.
- `afterChange` hooks and actions run before the commit. Their effects outside
  the database stay when the set is rolled back. On Postgres the first failed
  statement ends the set.
- There is no rebase: a stale set fails and the agent proposes again. A schema
  change between propose and apply fails the op `invalid`.
- Apply runs once per id, not once per set. A set stored again under a new id
  duplicates its creates and actions.
- The consumer's store is part of the trust boundary: apply trusts the
  `origin` of the set it is given, and the raw set may hold values the reviewer
  cannot read.
