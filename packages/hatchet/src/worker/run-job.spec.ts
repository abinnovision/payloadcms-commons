import { NonRetryableError } from "@hatchet-dev/typescript-sdk";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { runJob } from "./run-job.js";
import { bootPayload, createFakeHatchet } from "../../test/payload.js";
import { isLeased } from "../dispatch.js";

import type { HatchetJob } from "../dispatch.js";
import type { HatchetClient } from "@hatchet-dev/typescript-sdk";
import type { Job, Payload } from "payload";

describe("runJob", () => {
	const dispatch = vi.fn(() => Promise.resolve());
	const getStatus = vi.fn(() => Promise.resolve("CANCELLED"));
	let payload: Payload;

	beforeAll(async () => {
		payload = await bootPayload({
			key: "hatchet-run-job",
			hatchet: createFakeHatchet().client,
		});
	});

	beforeEach(() => {
		dispatch.mockClear();
	});

	afterAll(async () => {
		await payload.destroy();
	});

	const queue = async (
		task: string,
		waitUntil?: Date,
		input: object = {},
	): Promise<string> => {
		const job = (await payload.jobs.queue({
			overrideAccess: true,
			task: task as never,
			input,
			...(waitUntil ? { waitUntil } : {}),
		})) as Job;

		return String(job.id);
	};

	const findJob = async (jobId: string) =>
		(await payload.findByID({
			overrideAccess: true,
			collection: "payload-jobs",
			id: jobId,
			disableErrors: true,
		})) as HatchetJob | null;

	const run = (
		jobId: string,
		ctx: {
			slug?: string;
			runId?: string;
			retryCount?: number;
			queue?: string;
			abortController?: AbortController;
			maxDurationMs?: number;
		} = {},
	) =>
		runJob({
			payload,
			hatchet: {
				runs: { get_status: getStatus },
			} as unknown as HatchetClient,
			dispatch,
			input: {
				jobId,
				queue: ctx.queue ?? "default",
				slug: ctx.slug ?? "ok",
				concurrencyKey: jobId,
			},
			ctx: {
				abortController: ctx.abortController ?? new AbortController(),
				workflowRunId: () => ctx.runId ?? "run-1",
				retryCount: () => ctx.retryCount ?? 0,
				refreshTimeout: () => Promise.resolve(),
			},
			heartbeatMs: 1_000,
			maxDurationMs: ctx.maxDurationMs,
		});

	const leased = async (jobId: string) =>
		isLeased((await findJob(jobId)) as HatchetJob);

	const hold = async (
		jobId: string,
		runId: string,
		until = new Date(Date.now() + 60_000),
	): Promise<void> => {
		await payload.db.updateJobs({
			id: jobId,
			data: {
				processingUntil: until.toISOString(),
				processingToken: "other",
				hatchetRunId: runId,
			},
			returning: false,
		});
	};

	const expectRetryable = async (promise: Promise<unknown>): Promise<void> => {
		const error = await promise.catch((err: unknown) => err);

		expect(error).toBeInstanceOf(Error);
		expect(error).not.toBeInstanceOf(NonRetryableError);
	};

	it("runs a job to success", async () => {
		const jobId = await queue("ok");

		await expect(run(jobId)).resolves.toEqual({ status: "success" });
		expect(await findJob(jobId)).toBeNull();
	});

	it("dispatches the next attempt when Payload will retry", async () => {
		const jobId = await queue("fail");

		await expect(run(jobId, { slug: "fail" })).resolves.toEqual({
			status: "retry-dispatched",
		});
		expect(dispatch).toHaveBeenCalledWith(
			expect.objectContaining({ id: Number(jobId), totalTried: 1 }),
		);
	});

	it("fails without Hatchet retries once Payload gives up", async () => {
		const jobId = await queue("failFinal");

		await expect(run(jobId, { slug: "failFinal" })).rejects.toBeInstanceOf(
			NonRetryableError,
		);
	});

	it("skips a cancelled job", async () => {
		const jobId = await queue("cancel");

		await expect(run(jobId, { slug: "cancel" })).resolves.toEqual({
			status: "skipped",
		});
	});

	it("skips a job that no longer exists", async () => {
		await expect(run("999999")).resolves.toEqual({ status: "skipped" });
	});

	it("re-schedules a job that is not due yet and stamps the run id", async () => {
		const jobId = await queue("ok", new Date(Date.now() + 60_000));

		await expect(run(jobId)).resolves.toEqual({ status: "scheduled" });
		expect(dispatch).toHaveBeenCalledOnce();
		expect((await findJob(jobId))?.hatchetRunId).toBe("run-1");
	});

	it("skips a job held by another runner", async () => {
		const jobId = await queue("ok");
		await hold(jobId, "run-other");

		await expect(run(jobId, { retryCount: 1 })).resolves.toEqual({
			status: "skipped",
		});
		expect(await leased(jobId)).toBe(true);
	});

	it.each([
		["slug", { slug: "fail" }],
		["queue", { queue: "other" }],
	])("skips a run whose %s does not match the job", async (_field, ctx) => {
		const jobId = await queue("ok");
		const warn = vi.spyOn(payload.logger, "warn");

		await expect(run(jobId, ctx)).resolves.toEqual({ status: "skipped" });
		expect(warn).toHaveBeenCalledOnce();
		expect(await leased(jobId)).toBe(false);
		expect(await findJob(jobId)).toMatchObject({ totalTried: 0 });
		warn.mockRestore();
	});

	it("leaves a job with a slug unknown to this worker pending", async () => {
		const jobId = await queue("ok");
		await payload.db.updateJobs({
			id: jobId,
			data: { taskSlug: "unknown" },
			returning: false,
		});

		await expect(run(jobId, { slug: "unknown" })).resolves.toEqual({
			status: "skipped",
		});
		expect(await leased(jobId)).toBe(false);
		expect(await findJob(jobId)).toMatchObject({ hasError: false });
	});

	it("cancels a job that exceeds maxDurationMs", async () => {
		const jobId = await queue("wait", undefined, { ms: 60_000 });

		await expect(
			run(jobId, { slug: "wait", maxDurationMs: 50 }),
		).rejects.toBeInstanceOf(NonRetryableError);
		expect((await findJob(jobId))?.error).toEqual({ cancelled: true });
	});

	it("does not cancel a job that completed meanwhile", async () => {
		const jobId = await queue("wait", undefined, { ms: 60_000 });
		const result = run(jobId, { slug: "wait", maxDurationMs: 500 });
		await vi.waitFor(async () => {
			expect(await leased(jobId)).toBe(true);
		});
		await payload.db.updateJobs({
			id: jobId,
			data: { completedAt: new Date().toISOString() },
			returning: false,
		});

		await expect(result).rejects.toBeInstanceOf(NonRetryableError);
		expect(await findJob(jobId)).toMatchObject({
			hasError: false,
			completedAt: expect.any(String),
		});
	});

	it("retries once the lease lapses when Payload's runner throws", async () => {
		const jobId = await queue("crash");

		await expectRetryable(run(jobId, { slug: "crash" }));
		expect(await leased(jobId)).toBe(true);
	});

	// Aborts mid-task: SQLite cannot take the cancel's write while the claim writes.
	const abortWhileRunning = async (jobId: string) => {
		const abortController = new AbortController();
		const result = run(jobId, { slug: "wait", abortController });
		await vi.waitFor(async () => {
			expect(await leased(jobId)).toBe(true);
		});
		abortController.abort();

		return await result;
	};

	it("cancels the job when its Hatchet run is cancelled", async () => {
		const jobId = await queue("wait", undefined, { ms: 300 });

		await expect(abortWhileRunning(jobId)).resolves.toEqual({
			status: "skipped",
		});
		expect((await findJob(jobId))?.error).toEqual({ cancelled: true });
	});

	it("cancels the job when Hatchet reports the cancellation late", async () => {
		getStatus.mockResolvedValueOnce("RUNNING");
		const jobId = await queue("wait", undefined, { ms: 600 });

		await expect(abortWhileRunning(jobId)).resolves.toEqual({
			status: "skipped",
		});
		expect((await findJob(jobId))?.error).toEqual({ cancelled: true });
	});

	it("does not cancel a job another run took over", async () => {
		const jobId = await queue("wait", undefined, { ms: 300 });
		const abortController = new AbortController();
		const result = run(jobId, { slug: "wait", abortController });
		await vi.waitFor(async () => {
			expect(await leased(jobId)).toBe(true);
		});
		await payload.db.updateJobs({
			id: jobId,
			data: { hatchetRunId: "run-other" },
			returning: false,
		});
		abortController.abort();

		await expect(result).resolves.toEqual({ status: "success" });
	});

	it("keeps running the job when its Hatchet run timed out", async () => {
		getStatus.mockResolvedValueOnce("FAILED");
		const jobId = await queue("wait", undefined, { ms: 300 });

		await expect(abortWhileRunning(jobId)).resolves.toEqual({
			status: "success",
		});
	});

	it("waits for an earlier attempt that still holds the lease", async () => {
		const jobId = await queue("ok");
		await hold(jobId, "run-1");

		await expectRetryable(run(jobId, { retryCount: 1 }));
		expect(await leased(jobId)).toBe(true);
	});

	it("runs a job whose crashed attempt's lease lapsed", async () => {
		const jobId = await queue("ok");
		await hold(jobId, "run-1", new Date(Date.now() - 1_000));

		await expect(run(jobId, { retryCount: 1 })).resolves.toEqual({
			status: "success",
		});
	});
});
