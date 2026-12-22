# @abinnovision/payloadcms-hatchet

![Jobs queued in Payload are triggered by Hatchet and executed by Payload's own runner on a worker](https://raw.githubusercontent.com/abinnovision/payloadcms-commons/main/packages/hatchet/assets/header.png)

Runs [Payload CMS](https://payloadcms.com/) jobs on [Hatchet](https://hatchet.run).

Payload executes, Hatchet triggers. The `payload-jobs` collection stays the
system of record and Payload's own runner executes every job, with its retries,
backoff and task logs. Hatchet only decides when a job runs and on which worker,
which replaces polling with push, adds durable scheduling and gives each job a
run in the Hatchet dashboard.

> [!NOTE]
> Beta. Releases stay on `0.x` until the API settles, and a minor version may
> include breaking changes. Builds from unreleased changes are published under
> the `beta` npm tag.

## Install

```bash
yarn add @abinnovision/payloadcms-hatchet
```

- Peer dependency: `payload >=4.0.0-beta.7 <5`.
- The package is published as ESM only, matching Payload itself.

## How it works

1. **Queue.** The plugin wraps `payload.jobs.queue()`. After Payload writes the
   job, the plugin hands it to Hatchet. Inside a transaction it waits for the
   commit and drops the job on rollback.
2. **Dispatch.** A due job becomes a run of the Hatchet task for its queue, a
   job with a future `waitUntil` becomes a scheduled run. The plugin records
   `hatchetRunId` or `hatchetScheduledId` and `hatchetDispatchedAt` on the job.
3. **Run.** A worker receives the run, checks that the stored job matches the
   run input and calls `payload.jobs.runByID()`. Payload claims the job with its
   processing lease, runs it and records the result, as it does under `autoRun`.
4. **Outcome.** A finished job ends the run. A job Payload will retry is
   dispatched again at the `waitUntil` Payload set for the backoff. A job that
   exhausted its retries fails the run without a Hatchet retry.
5. **Recovery.** A worker crash leaves the job claimed until its lease lapses.
   Hatchet retries the run, and the maintenance cron re-dispatches any job that
   slipped through, e.g. while Hatchet was unreachable.

| Payload                     | Hatchet                                                |
| --------------------------- | ------------------------------------------------------ |
| Queue                       | Task named `payload-<queue>`                           |
| Queued job                  | Run of that task, with the job id as input             |
| `waitUntil` in the future   | Scheduled run at `waitUntil`                           |
| Retry with backoff          | New run scheduled at the `waitUntil` Payload set       |
| `concurrencyKey`            | Concurrency group, one run at a time, queued in order  |
| Task or workflow `schedule` | Maintenance cron calling `handleSchedules`             |
| Job id                      | `payloadJobId` run metadata, `hatchetRunId` on the job |

## Plugin

```ts
// payload.config.ts
import { hatchetPlugin } from "@abinnovision/payloadcms-hatchet";
import { buildConfig } from "payload";

export default buildConfig({
  // ...
  jobs: { tasks: [/* ... */] },
  plugins: [hatchetPlugin()],
});
```

| Option              | Type                        | Default                  | Description                                                          |
| ------------------- | --------------------------- | ------------------------ | -------------------------------------------------------------------- |
| `enabled`           | `boolean`                   | `true`                   | With `false`, only the fields are added. See below.                  |
| `client`            | `() => HatchetClient`       | `HatchetClient.init()`   | Creates the client on the first dispatch, never during Payload boot. |
| `taskName`          | `(queue: string) => string` | `` `payload-${queue}` `` | Hatchet task name per Payload queue. Must match the worker's option. |
| `dispatchTimeoutMs` | `number`                    | `2000`                   | Longest wait for each Hatchet call during dispatch.                  |

The default client reads `HATCHET_CLIENT_TOKEN` and the other `HATCHET_CLIENT_*`
variables from the environment.

When enabled, the plugin changes the jobs config:

- `jobs.autoRun` is removed. Hatchet is the only trigger.
- `jobs.access.run` denies everyone unless the config sets it. That closes
  `/api/payload-jobs/run` and `/api/payload-jobs/handle-schedules`.
- `jobs.processingLease.duration` defaults to 60 seconds instead of 20 minutes,
  so a crashed worker's job is free again within Hatchet's retries.

With `enabled: false` the plugin only adds its fields, so the schema and
migrations stay the same whether Hatchet is used or not, and Payload's runner
stays in charge. Mount it always and switch it, e.g.
`hatchetPlugin({ enabled: Boolean(process.env.HATCHET_CLIENT_TOKEN) })`.

A config without tasks or workflows has no jobs collection; the plugin then
installs nothing.

## Worker

The worker is a long-running process that boots the same Payload config. It
registers one Hatchet task per queue it serves, plus the maintenance cron, and
executes every run it receives with Payload's own runner. Pick one of three ways
to start it.

### Dedicated process

The default for production. `runHatchetWorker` boots Payload, starts the worker
and stops it on SIGTERM or SIGINT. Running jobs get up to `shutdownTimeoutMs` to
finish, then it resolves. It never exits the process itself.

```ts
// src/worker.ts
import { runHatchetWorker } from "@abinnovision/payloadcms-hatchet/worker";
import config from "@payload-config";

await runHatchetWorker({ config, queues: ["default"] });
```

```bash
payload run src/worker.ts
```

`payload run` exits once the script resolves, so the process exits with code 0
after the drain.

### Inside Next.js

`registerHatchetWorker` from `/next` runs the same worker inside the Next.js
server, from `instrumentation.ts`. It suits small deployments that run a single
app process:

```ts
// src/instrumentation.ts
import { registerHatchetWorker } from "@abinnovision/payloadcms-hatchet/next";

export const register = async (): Promise<void> => {
  // Keeps the config import out of the edge bundle.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await registerHatchetWorker({
      config: () => import("@payload-config"),
      queues: ["default"],
      enabled: process.env.HATCHET_IN_PROCESS_WORKER === "true",
    });
  }
};
```

The entry itself is edge-safe and does nothing outside the Node.js runtime, but
the `config` loader is the app's own code, so the app has to guard it.

It starts one worker per process, which survives dev reloads, and does not wait
for it, so the server starts right away. Without `HATCHET_CLIENT_TOKEN` and
without a `hatchet` client it logs a warning and starts nothing.

Both scripts need two environment variables:

```json
{
  "scripts": {
    "dev": "NEXT_EXIT_TIMEOUT_MS=35000 NEXT_MANUAL_SIG_HANDLE=true next dev",
    "start": "NEXT_MANUAL_SIG_HANDLE=true next start"
  }
}
```

- `NEXT_MANUAL_SIG_HANDLE=true` stops Next.js from exiting on SIGTERM and
  SIGINT. `registerHatchetWorker` then exits once the running jobs finished or
  `shutdownTimeoutMs` passed, with code 143 or 130. It does so even with
  `enabled: false`, since Next.js no longer exits on its own.
- `NEXT_EXIT_TIMEOUT_MS` is how long `next dev` waits for its server process
  before killing it, 100 ms by default. Set it above `shutdownTimeoutMs`.

Next.js reads both before it loads `.env`, so they have to be set in the script
or the real environment. Without them Next.js exits right away and Hatchet
retries the cut-off job once its processing lease lapses.

Bundled by Turbopack, the Hatchet SDK cannot open the worker's listener
("Cannot find module as expression is too dynamic") and the worker never
receives a run. Let Node.js load it:

```js
// next.config.mjs
const nextConfig = {
  serverExternalPackages: ["@hatchet-dev/typescript-sdk"],
};
```

Caveats:

- `NEXT_MANUAL_SIG_HANDLE` is documented for `next start` only, and
  `NEXT_EXIT_TIMEOUT_MS` not at all. Their behaviour under `next dev` may change
  with a Next.js release.
- The exit drops HTTP requests still open at that moment. The server keeps
  accepting requests while the jobs drain.
- Every server instance runs a worker. Scaling the app scales the workers, with
  `slots` runs each.
- On SQLite, run the worker in-process or as a dedicated process, not both:
  SQLite allows a single writer.

### Own bootstrap

`createHatchetWorker` takes a booted Payload instance and returns the Hatchet
worker without starting it, for processes that boot Payload themselves or own
their shutdown:

```ts
import { createHatchetWorker } from "@abinnovision/payloadcms-hatchet/worker";
import { getPayload } from "payload";

import config from "./payload.config.js";

const payload = await getPayload({ config });
const worker = await createHatchetWorker({ payload, queues: ["default"] });

await worker.start();
```

### Options

All three take these options. `runHatchetWorker` and `registerHatchetWorker`
take `config` instead of `payload` and set `handleKill` themselves.

| Option          | Type                                  | Default                  | Description                                                     |
| --------------- | ------------------------------------- | ------------------------ | --------------------------------------------------------------- |
| `queues`        | `string[]`                            | required                 | Payload queues this worker executes.                            |
| `payload`       | `Payload`                             | required                 | `createHatchetWorker` only. A booted Payload instance.          |
| `hatchet`       | `HatchetClient`                       | `HatchetClient.init()`   | Client to register the tasks with.                              |
| `name`          | `string`                              | `"payload"`              | Worker name in Hatchet.                                         |
| `slots`         | `number`                              | Hatchet's default        | Concurrent runs on this worker.                                 |
| `handleKill`    | `boolean`                             | `true`                   | `createHatchetWorker` only. Exit the process on SIGTERM/SIGINT. |
| `taskName`      | `(queue: string) => string`           | `` `payload-${queue}` `` | Must match the plugin's option.                                 |
| `maintenance`   | `{ cron?, staleAfterMs? }` or `false` | `*/5 * * * *`, 5 min     | Maintenance cron. See below.                                    |
| `heartbeatMs`   | `number`                              | `20000`                  | How often a running job refreshes its Hatchet timeout.          |
| `maxDurationMs` | `number`                              | unlimited                | Milliseconds after which a running job is cancelled.            |

`runHatchetWorker` and `registerHatchetWorker` add:

| Option              | Type                                                     | Default  | Description                                                   |
| ------------------- | -------------------------------------------------------- | -------- | ------------------------------------------------------------- |
| `config`            | `SanitizedConfig`, its promise, or a function loading it | required | `registerHatchetWorker` takes the loader function only.       |
| `shutdownTimeoutMs` | `number`                                                 | `30000`  | Longest wait for running jobs after a signal.                 |
| `enabled`           | `boolean`                                                | `true`   | `registerHatchetWorker` only. With `false`, starts no worker. |

### Maintenance

The maintenance task runs Payload's `handleSchedules` and sweeps every queue. It
re-dispatches runnable jobs that no runner holds, including those whose
processing lease lapsed, and whose last dispatch is older than `staleAfterMs`,
oldest first and at most 100 per run. A job whose Hatchet run is still queued or
running is left alone and checked again after another `staleAfterMs`. That
covers worker crashes and jobs whose dispatch failed or timed out while Hatchet
was unreachable. Running it on several workers is harmless.

### Retries and crashes

Payload owns job retries. Hatchet retries a run only after a worker crash, a
timeout or an infrastructure or database error, up to six times after 2, 4, 8,
16, 32 and 60 seconds (`min(2^n, 60)`, no initial delay).

After a crash the job stays claimed until Payload's processing lease lapses, so
the early retries find it taken and a later one runs it. The plugin's 60-second
lease fits twice into the 122 seconds of retries. With a longer lease,
maintenance re-dispatches the job instead.

While a job runs, Payload renews its lease every third of its duration, and the
worker refreshes the run's 60-second Hatchet timeout every `heartbeatMs`.

### Deployment

| Platform                | Dedicated process                | In-process                                                           |
| ----------------------- | -------------------------------- | -------------------------------------------------------------------- |
| Docker, Kubernetes      | A second container or Deployment | Yes. Set the stop grace period above `shutdownTimeoutMs`.            |
| Railway, Render, Fly.io | A second service                 | Yes. Check the platform's shutdown timeout against the drain.        |
| VPS (systemd, PM2)      | A second unit or process         | Yes. Set the process manager's stop timeout above the drain.         |
| Vercel                  | Required, hosted elsewhere       | No: functions are short-lived and Hatchet v1 has no webhook workers. |

Docker stops a container after 10 seconds and Kubernetes after 30 by default.

## Semantics

- Hatchet decides the order, roughly first in, first out. `jobs.processingOrder`
  and the `sequential` option of `runJobs` are ignored. Give jobs a shared
  `concurrencyKey` to run them one after another.
- A worker leaves a job whose task or workflow it does not know pending instead
  of failing it, and maintenance dispatches it again later. The app can deploy
  before the worker.
- Moving a job's `waitUntil` earlier through the Local API dispatches it again.
  Moving it later needs nothing: the early run finds the job not due and books a
  new run.
- Deleting or cancelling a job through the Local API deletes its booked Hatchet
  run. Paths that skip collection hooks, such as `payload.db.deleteMany`, leave
  the booked run in place. It does nothing when it fires.
- With `maxDurationMs`, a job that runs longer is cancelled and its Hatchet run
  fails without a retry, which frees the slot. A job that completed or failed in
  the meantime keeps its result.
- Cancelling a run in the Hatchet dashboard cancels the Payload job. This is
  cooperative: the current task finishes and later tasks do not run. A run that
  timed out in Hatchet does not cancel the job.
- A run only executes the job its input describes: a run whose queue or slug
  does not match the stored job is skipped with a warning.
- A job held by another runner, such as Payload's own, is skipped. If that
  runner leaves it pending, maintenance dispatches it again after
  `staleAfterMs`.

## Migrating from Payload's runner

1. Remove external callers of `/api/payload-jobs/run`, such as Vercel cron
   entries, and other schedulers of `payload.jobs.run()`. The plugin sets
   `jobs.access.run` to deny everyone unless the config already sets it, which
   closes that endpoint and `/api/payload-jobs/handle-schedules`. The worker
   calls the Local API with `overrideAccess` and keeps working.
2. Add the plugin and start a worker. Jobs queued before the plugin are picked up
   by maintenance once they are older than `staleAfterMs`. A job still running
   under the old runner is skipped and dispatched again if it is left pending.

## Requirements and caveats

- Use one Hatchet tenant or namespace per deployment. Task names are not
  namespaced by the package; set `taskName` or `HATCHET_CLIENT_NAMESPACE`.
- A worker process has to be running. Without one, jobs queue up in Hatchet and
  nothing executes them.
- The plugin adds the read-only fields `hatchetRunId`, `hatchetScheduledId` and
  `hatchetDispatchedAt` to `payload-jobs`, shown in the sidebar, so SQL
  adapters need a migration.
- Task and workflow `schedule`s are evaluated on the maintenance cron, every five
  minutes by default. Set `maintenance.cron` for finer schedules.
- A job queued in a transaction is dispatched when the transaction commits, and
  the commit waits for Hatchet to accept it, adding latency of up to
  `dispatchTimeoutMs` per Hatchet call. A timed-out dispatch is logged and
  recovered by maintenance.
- Jobs queued where `onInit` is skipped (`disableOnInit`, `payload migrate` and
  other CLI commands) are not dispatched directly. Maintenance picks them up
  after `staleAfterMs`.
- Payload concurrency keys are global, Hatchet concurrency groups are per queue
  task. Jobs sharing a key across queues are only serialized by Payload's own
  concurrency control.
- Handlers must not block the event loop for longer than the processing lease.
  A blocked lease renewal makes the job look dead and lets another run take it.
- On SQLite, transactions are off unless the adapter is created with
  `sqliteAdapter({ transactionOptions: {} })`. Without them every job is
  dispatched straight away.
- Payload deletes completed jobs by default (`jobs.deleteJobOnComplete`). Set it
  to `false` to keep the `payload-jobs` rows next to the Hatchet runs.
