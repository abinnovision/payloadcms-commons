import { describe, expect, it, vi } from "vitest";

import {
	forceDraftWrite,
	forceDraftWriteGlobal,
	installDraftGuards,
	installGlobalDraftGuards,
	refusePublish,
	refusePublishGlobal,
} from "./draft-guard.js";
import {
	hasPublishIntent,
	hasTrashIntent,
	withDuplicateIntent,
	withPublishIntent,
	withTrashIntent,
} from "./publish-intent.js";

const mcpxRequest = {
	context: {
		mcpx: {
			principal: "connection:1",
			capabilities: { collections: {}, globals: {}, tools: {} },
		},
	},
};
const restRequest = { context: {} };

/**
 * Runs the `beforeOperation` hook and returns the arguments the operation
 * would receive.
 */
const operationArgumentsFor = (
	args: Record<string, unknown>,
	operation = "update",
	req: Record<string, unknown> = mcpxRequest,
): Record<string, unknown> => {
	const hookArgs: unknown = {
		args,
		collection: { slug: "pages" },
		operation,
		req,
	};

	return forceDraftWrite(hookArgs as never) as Record<string, unknown>;
};

const runRefusal = (
	status: unknown,
	req: Record<string, unknown> = mcpxRequest,
	publishing = false,
) => {
	const warn = vi.fn();
	const base = status === undefined ? {} : { _status: status };
	const data = publishing ? withPublishIntent(base) : base;
	const hookArgs: unknown = {
		collection: { slug: "pages" },
		data,
		req: { ...req, payload: { logger: { warn } } },
	};

	return { call: () => refusePublish(hookArgs as never), data, warn };
};

describe("forceDraftWrite", () => {
	it("leaves a non-mcpx operation untouched", () => {
		const args = { data: { _status: "published" }, draft: false };

		expect(operationArgumentsFor(args, "update", restRequest)).toEqual(args);
	});

	it("leaves operations other than create and update untouched", () => {
		const args = { where: { id: { equals: 1 } } };

		expect(operationArgumentsFor(args, "delete")).toEqual(args);
	});

	it("forces a draft save", () => {
		expect(operationArgumentsFor({ data: {}, draft: false })).toMatchObject({
			autosave: false,
			draft: true,
			overrideLock: false,
			trash: false,
		});
	});

	it("drops a published status smuggled in alongside draft", () => {
		const args = operationArgumentsFor({
			data: { _status: "published", title: "Probe" },
			draft: true,
		});

		expect(args["data"]).toEqual({ title: "Probe" });
	});

	it("drops a draft status too, leaving payload to set it", () => {
		expect(
			operationArgumentsFor({ data: { _status: "draft", title: "Probe" } })[
				"data"
			],
		).toEqual({ title: "Probe" });
	});

	it("drops a soft delete marker", () => {
		expect(
			operationArgumentsFor({
				data: { deletedAt: "2026-01-01", title: "Probe" },
			})["data"],
		).toEqual({ title: "Probe" });
	});

	it("removes the bulk where clause", () => {
		expect(
			operationArgumentsFor({ data: {}, where: { slug: { exists: true } } }),
		).not.toHaveProperty("where");
	});

	it("removes the publish, locale and duplication arguments", () => {
		const args = operationArgumentsFor({
			data: {},
			duplicateFromID: "1",
			overwriteExistingFiles: true,
			publishAllLocales: true,
			publishSpecificLocale: "de",
			selectedLocales: ["de"],
			unpublishAllLocales: true,
		});

		for (const key of [
			"duplicateFromID",
			"overwriteExistingFiles",
			"publishAllLocales",
			"publishSpecificLocale",
			"selectedLocales",
			"unpublishAllLocales",
		]) {
			expect(args).not.toHaveProperty(key);
		}
	});

	it("preserves the arguments it does not police", () => {
		expect(
			operationArgumentsFor({ data: { title: "Probe" }, depth: 0, id: "1" }),
		).toMatchObject({ depth: 0, id: "1" });
	});

	it("tolerates an operation with no data", () => {
		expect(operationArgumentsFor({ id: "1" })).toMatchObject({ draft: true });
	});
});

describe("forceDraftWrite on a marked publish", () => {
	it("turns the operation into a publish, and nothing else", () => {
		const args = operationArgumentsFor({
			data: withPublishIntent({
				title: "Probe",
				_status: "draft",
				deletedAt: "now",
			}),
			id: "1",
			where: { id: { equals: "2" } },
			publishSpecificLocale: "de",
			overrideLock: true,
			trash: true,
		});

		expect(args).toMatchObject({
			draft: false,
			data: { title: "Probe", _status: "published" },
			autosave: false,
			overrideLock: false,
			trash: false,
		});
		expect(args["data"]).not.toHaveProperty("deletedAt");

		expect(args).not.toHaveProperty("where");
		expect(args).toMatchObject({ publishSpecificLocale: "de" });
	});

	it("keeps publishAllLocales and strips unpublishAllLocales", () => {
		const args = operationArgumentsFor({
			data: withPublishIntent({}),
			id: "1",
			publishAllLocales: true,
			unpublishAllLocales: true,
		});

		expect(args).toMatchObject({ draft: false, publishAllLocales: true });
		expect(args).not.toHaveProperty("unpublishAllLocales");
	});

	it("carries the marker on, because the alarm still needs it", () => {
		const args = operationArgumentsFor({
			data: withPublishIntent({}),
			id: "1",
		});

		expect(hasPublishIntent(args["data"])).toBe(true);
	});

	it("leaves an unmarked write on the same document a draft", () => {
		const args = operationArgumentsFor({ data: {}, id: "1" });

		expect(args).toMatchObject({ draft: true });
		expect(args["data"]).not.toHaveProperty("_status");
	});

	it("does not publish a create", () => {
		const args = operationArgumentsFor(
			{ data: withPublishIntent({}), id: "1" },
			"create",
		);

		expect(args).toMatchObject({ draft: true });
	});
});

describe("forceDraftWrite on a marked duplicate", () => {
	it("keeps the source id and saves a draft without the marker", () => {
		const args = operationArgumentsFor(
			{
				data: withDuplicateIntent({ _status: "published" }),
				duplicateFromID: "1",
				selectedLocales: ["de"],
			},
			"create",
		);

		expect(args).toMatchObject({ draft: true, duplicateFromID: "1" });
		expect(args["data"]).toEqual({});
		expect(args).not.toHaveProperty("selectedLocales");
	});

	it("strips the source id on an update", () => {
		const args = operationArgumentsFor({
			data: withDuplicateIntent({}),
			duplicateFromID: "1",
			id: "2",
		});

		expect(args).not.toHaveProperty("duplicateFromID");
	});
});

describe("forceDraftWrite on a marked trash move", () => {
	it("keeps the soft delete marker and saves no draft", () => {
		const args = operationArgumentsFor({
			data: withTrashIntent({
				deletedAt: "now",
				_status: "published",
				title: "Probe",
			}),
			id: "1",
			publishAllLocales: true,
			publishSpecificLocale: "de",
			overrideLock: true,
			trash: true,
		});

		expect(args).toMatchObject({
			draft: false,
			data: { deletedAt: "now" },
			overrideLock: false,
			trash: false,
		});
		expect(args["data"]).not.toHaveProperty("_status");
		expect(args["data"]).not.toHaveProperty("title");
		expect(args).not.toHaveProperty("publishAllLocales");
		expect(args).not.toHaveProperty("publishSpecificLocale");
		expect(hasTrashIntent(args["data"])).toBe(true);
	});

	it("does not trash on a create", () => {
		const args = operationArgumentsFor(
			{ data: withTrashIntent({ deletedAt: "now" }) },
			"create",
		);

		expect(args).toMatchObject({ draft: true });
		expect(args["data"]).not.toHaveProperty("deletedAt");
	});
});

describe("refusePublish", () => {
	it("leaves a non-mcpx publish alone", () => {
		const { call } = runRefusal("published", restRequest);

		expect(call()).toEqual({ _status: "published" });
	});

	it("allows an mcpx draft", () => {
		expect(runRefusal("draft").call()).toEqual({ _status: "draft" });
	});

	it("refuses an mcpx publish and reports it", () => {
		const { call, warn } = runRefusal("published");

		expect(call).toThrow(/only write drafts/);
		expect(warn).toHaveBeenCalledOnce();
	});

	it("refuses an mcpx write with no status", () => {
		expect(runRefusal(undefined).call).toThrow();
	});

	it("allows the publish the write was marked for, and only that", () => {
		expect(runRefusal("published", mcpxRequest, true).call()).toMatchObject({
			_status: "published",
		});
		expect(runRefusal("draft", mcpxRequest, true).call).toThrow(
			/would not have saved/,
		);
	});

	it("lets a marked trash move keep the stored status", () => {
		const warn = vi.fn();
		const data = withTrashIntent({ _status: "published" });
		const hookArgs: unknown = {
			collection: { slug: "pages" },
			data,
			req: { ...mcpxRequest, payload: { logger: { warn } } },
		};

		expect(refusePublish(hookArgs as never)).toEqual({ _status: "published" });
		expect(hasTrashIntent(data)).toBe(false);
	});

	it("takes the marker off, so nothing downstream sees it", () => {
		const { call, data } = runRefusal("published", mcpxRequest, true);

		call();

		expect(hasPublishIntent(data)).toBe(false);
	});
});

/**
 * Runs the global `beforeOperation` hook and returns the arguments the
 * operation would receive.
 */
const globalOperationArgumentsFor = (
	args: Record<string, unknown>,
	operation = "update",
	req: Record<string, unknown> = mcpxRequest,
	global: Record<string, unknown> = {
		slug: "site-settings",
		versions: { drafts: true },
	},
): Record<string, unknown> => {
	const hookArgs: unknown = {
		args,
		global,
		operation,
		req,
	};

	return forceDraftWriteGlobal(hookArgs as never) as Record<string, unknown>;
};

describe("forceDraftWriteGlobal", () => {
	it("leaves a non-MCP request untouched", () => {
		const args = { data: { _status: "published" }, slug: "site-settings" };

		expect(globalOperationArgumentsFor(args, "update", restRequest)).toBe(args);
	});

	it("leaves a read untouched", () => {
		const args = { slug: "site-settings" };

		expect(globalOperationArgumentsFor(args, "read")).toBe(args);
	});

	it("strips the status from a draft save", () => {
		const next = globalOperationArgumentsFor({
			data: { _status: "published", title: "Home" },
			draft: true,
			slug: "site-settings",
		});

		expect(next["draft"]).toBe(true);
		expect(next["data"]).toEqual({ title: "Home" });
	});

	it.each([false, undefined])(
		"refuses and logs a write that is not a draft save (draft: %s)",
		(draft) => {
			const warn = vi.fn();
			const req = { ...mcpxRequest, payload: { logger: { warn } } };

			expect(() =>
				globalOperationArgumentsFor(
					{ data: { title: "Home" }, draft, slug: "site-settings" },
					"update",
					req,
				),
			).toThrow(/may only write drafts/);
			expect(warn).toHaveBeenCalledWith(
				expect.stringContaining("site-settings"),
			);
		},
	);

	it("lets a global without drafts through without draft: true", () => {
		const args = { data: { title: "Home" }, slug: "banner" };

		expect(
			globalOperationArgumentsFor(args, "update", mcpxRequest, {
				slug: "banner",
			}),
		).toMatchObject({ slug: "banner" });
	});

	it("strips every publish vector updateGlobal accepts", () => {
		const next = globalOperationArgumentsFor({
			data: { title: "Home" },
			draft: true,
			publishAllLocales: true,
			publishSpecificLocale: "de",
			slug: "site-settings",
			unpublishAllLocales: true,
		});

		expect(next).not.toHaveProperty("publishAllLocales");
		expect(next).not.toHaveProperty("publishSpecificLocale");
		expect(next).not.toHaveProperty("unpublishAllLocales");
	});

	it("keeps publishAllLocales on a marked publish only", () => {
		const next = globalOperationArgumentsFor({
			data: withPublishIntent({}),
			draft: false,
			publishAllLocales: true,
			slug: "site-settings",
			unpublishAllLocales: true,
		});

		expect(next).toMatchObject({
			data: { _status: "published" },
			publishAllLocales: true,
		});
		expect(next).not.toHaveProperty("unpublishAllLocales");
	});

	it("keeps the slug, so the operation still knows what it updates", () => {
		const next = globalOperationArgumentsFor({
			data: { title: "Home" },
			draft: true,
			slug: "site-settings",
		});

		expect(next["slug"]).toBe("site-settings");
	});
});

describe("refusePublishGlobal", () => {
	const run = (status: unknown, req: Record<string, unknown> = mcpxRequest) => {
		const warn = vi.fn();
		const hookArgs: unknown = {
			data: status === undefined ? {} : { _status: status },
			global: { slug: "site-settings" },
			req: { ...req, payload: { logger: { warn } } },
		};

		return { call: () => refusePublishGlobal(hookArgs as never), warn };
	};

	it("passes a draft through", () => {
		expect(() => run("draft").call()).not.toThrow();
	});

	it("refuses anything that would not land as a draft", () => {
		const { call, warn } = run("published");

		expect(call).toThrow(/may only write drafts/);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("site-settings"));
	});

	it("ignores writes that did not come from MCP", () => {
		expect(() => run("published", restRequest).call()).not.toThrow();
	});
});

/*
 * Appended after every hook the config declares, so none of those can undo
 * what the guards enforce.
 */
describe("installDraftGuards and installGlobalDraftGuards", () => {
	it("run the guards after the hooks a config already declares", () => {
		const declared = () => undefined;
		const [collection] = installDraftGuards([
			{
				slug: "pages",
				versions: { drafts: true },
				fields: [],
				hooks: { beforeChange: [declared], beforeOperation: [declared] },
			},
		]);
		const [global] = installGlobalDraftGuards([
			{
				slug: "site-settings",
				versions: { drafts: true },
				fields: [],
				hooks: { beforeChange: [declared], beforeOperation: [declared] },
			},
		]);

		expect(collection?.hooks).toMatchObject({
			beforeChange: [declared, refusePublish],
			beforeOperation: [declared, forceDraftWrite],
		});
		expect(global?.hooks).toMatchObject({
			beforeChange: [declared, refusePublishGlobal],
			beforeOperation: [declared, forceDraftWriteGlobal],
		});
	});
});
