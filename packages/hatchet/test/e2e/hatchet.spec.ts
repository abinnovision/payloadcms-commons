import { APIContracts, HatchetClient } from "@hatchet-dev/typescript-sdk";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { createHatchetWorker } from "../../src/worker/index.js";
import { bootPayload } from "../payload.js";

import type { HatchetJob } from "../../src/dispatch.js";
import type { Worker } from "@hatchet-dev/typescript-sdk";
import type { Payload } from "payload";

const { CANCELLED, COMPLETED, FAILED } = APIContracts.V1TaskStatus;

const poll = { timeout: 45_000, interval: 250 };

describe("hatchet e2e", () => {
	const { token, hostPort, apiUrl } = inject("hatchet");
	const hatchet = HatchetClient.init({
		token,
		host_port: hostPort,
		api_url: apiUrl,
		tls_config: { tls_strategy: "none" },
		log_level: "ERROR",
	});
	let payload: Payload;
	let worker: Worker;

	const getJob = async (id: number | string) =>
		(await payload.findByID({
			collection: "payload-jobs",
			id,
			depth: 0,
			disableErrors: true,
			overrideAccess: true,
		})) as HatchetJob | null;

	beforeAll(async () => {
		payload = await bootPayload({
			key: "hatchet-e2e",
			hatchet,
			config: { jobs: { deleteJobOnComplete: false } },
		});
		worker = await createHatchetWorker({
			payload,
			hatchet,
			queues: ["default"],
			handleKill: false,
			// Triggered by hand below; the cron must not fire during the run.
			maintenance: { cron: "0 0 1 1 *", staleAfterMs: 0 },
		});
		void worker.start();
	});

	afterAll(async () => {
		await worker.stop();
		await payload.destroy();
	});

	it("runs a queued job through a Hatchet run", async () => {
		const { id } = await payload.jobs.queue({
			overrideAccess: true,
			task: "ok",
			input: {},
		});

		await expect
			.poll(() => getJob(id), poll)
			.toMatchObject({ completedAt: expect.any(String), hasError: false });

		const job = await getJob(id);
		await expect
			.poll(() => hatchet.runs.get_status(job?.hatchetRunId as string), poll)
			.toBe(COMPLETED);
	});

	it("runs a delayed job from a Hatchet scheduled run at its waitUntil", async () => {
		const waitUntil = new Date(Date.now() + 5000);
		const { id } = await payload.jobs.queue({
			overrideAccess: true,
			task: "ok",
			input: {},
			waitUntil,
		});
		const scheduledId = (await getJob(id))?.hatchetScheduledId;

		expect(scheduledId).toEqual(expect.any(String));
		await expect(
			hatchet.schedules.get(scheduledId as string),
		).resolves.toMatchObject({ metadata: { id: scheduledId } });

		await expect
			.poll(() => getJob(id), poll)
			.toMatchObject({ completedAt: expect.any(String) });
		expect(
			Date.parse((await getJob(id))?.completedAt as string),
		).toBeGreaterThanOrEqual(waitUntil.getTime());
	});

	it("deletes the scheduled run when the job is cancelled", async () => {
		const { id } = await payload.jobs.queue({
			overrideAccess: true,
			task: "ok",
			input: {},
			waitUntil: new Date(Date.now() + 60_000),
		});
		const scheduledId = (await getJob(id))?.hatchetScheduledId as string;

		await payload.jobs.cancelByID({ id, overrideAccess: true });

		await expect(hatchet.schedules.get(scheduledId)).rejects.toThrow();
	});

	it("retries through Payload and fails the last run once retries are exhausted", async () => {
		const { id } = await payload.jobs.queue({
			overrideAccess: true,
			task: "fail",
			input: {},
		});

		await expect
			.poll(() => getJob(id), poll)
			.toMatchObject({ hasError: true, totalTried: 2 });

		const job = await getJob(id);
		await expect
			.poll(() => hatchet.runs.get_status(job?.hatchetRunId as string), poll)
			.toBe(FAILED);
	});

	it("cancels the Payload job when its Hatchet run is cancelled", async () => {
		const { id } = await payload.jobs.queue({
			overrideAccess: true,
			task: "wait",
			input: { ms: 20_000 },
		});

		await expect
			.poll(() => getJob(id), poll)
			.toMatchObject({
				processingUntil: expect.any(String),
				hatchetRunId: expect.any(String),
			});

		const runId = (await getJob(id))?.hatchetRunId as string;
		await hatchet.runs.cancel({ ids: [runId] });

		await expect
			.poll(() => getJob(id), { ...poll, timeout: 15_000 })
			.toMatchObject({ hasError: true, error: { cancelled: true } });
		expect(await hatchet.runs.get_status(runId)).toBe(CANCELLED);
	});

	it("re-dispatches a job that was never dispatched when maintenance runs", async () => {
		// Created past the plugin's queue wrapper, so nothing reached Hatchet.
		const { id } = await payload.create({
			collection: "payload-jobs",
			data: { taskSlug: "ok", queue: "default", input: {} },
			overrideAccess: true,
		});

		expect((await getJob(id))?.hatchetRunId).toBeFalsy();

		await hatchet.runNoWait("payload-maintenance", {}, {});

		await expect
			.poll(() => getJob(id), poll)
			.toMatchObject({
				completedAt: expect.any(String),
				hatchetRunId: expect.any(String),
			});
	});

	// Runs last: it stops the shared worker.
	it("lets a running job finish before the worker stops", async () => {
		const { id } = await payload.jobs.queue({
			overrideAccess: true,
			task: "wait",
			input: { ms: 3000 },
		});

		await expect
			.poll(() => getJob(id), poll)
			.toMatchObject({ processingUntil: expect.any(String) });

		await worker.stop();

		const job = await getJob(id);
		expect(job).toMatchObject({
			completedAt: expect.any(String),
			hasError: false,
		});
		await expect
			.poll(() => hatchet.runs.get_status(job?.hatchetRunId as string), poll)
			.toBe(COMPLETED);
	});
});
