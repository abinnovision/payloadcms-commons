import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { createMcpClient } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";
import {
	defineMcpxTool,
	jsonResult,
	mcpxReadRequest,
} from "../../src/index.js";
import { casefiles, dossiers } from "../fixtures/security.js";

import type { McpClient } from "./helpers/mcp.js";
import type { Booted } from "./helpers/payload.js";

const CACHE_KEY = "mcpx-integration-read-request";

/**
 * Reads a casefile at depth 1 through the bounded request.
 */
const readCasefile = defineMcpxTool({
	name: "readCasefile",
	description: "Reads a casefile with its dossier populated.",
	inputSchema: { id: z.union([z.string(), z.number()]) },
	handler: async ({ args, scope }) =>
		jsonResult(
			await scope.req.payload.findByID({
				collection: "casefiles" as never,
				id: args.id,
				depth: 1,
				overrideAccess: false,
				req: mcpxReadRequest(scope),
			}),
		),
});

describe("mcpxReadRequest in a custom tool", () => {
	let booted: Booted;
	let withDossiers: McpClient;
	let withoutDossiers: McpClient;
	let casefileId: number | string;
	let dossierId: number | string;

	beforeAll(async () => {
		booted = await bootPayload({
			key: CACHE_KEY,
			collections: [casefiles, dossiers],
			plugin: {
				collections: {
					casefiles: { write: false },
					dossiers: { write: false },
				},
				tools: [readCasefile],
				presets: {
					"with-dossiers": {
						label: "With dossiers",
						capabilities: {
							collections: {
								casefiles: { read: true },
								dossiers: { read: true },
							},
							tools: { readCasefile: true },
						},
					},
					"without-dossiers": {
						label: "Without dossiers",
						capabilities: {
							collections: { casefiles: { read: true } },
							tools: { readCasefile: true },
						},
					},
				},
			},
		});

		const { payload } = booted;
		const dossier = await payload.create({
			collection: "dossiers" as never,
			data: { title: "Linked dossier" },
			overrideAccess: true,
		});
		const casefile = await payload.create({
			collection: "casefiles" as never,
			data: { _status: "published", title: "Casefile", dossier: dossier.id },
			overrideAccess: true,
		});

		dossierId = dossier.id;
		casefileId = casefile.id;

		withDossiers = createMcpClient(
			booted,
			(await seedConnection(payload, { preset: "with-dossiers" })).key,
		);
		withoutDossiers = createMcpClient(
			booted,
			(await seedConnection(payload, { preset: "without-dossiers" })).key,
		);
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	it("populates a relation into a collection the key can read", async () => {
		const result = await withDossiers.call("readCasefile", { id: casefileId });

		expect(result.isError).toBe(false);
		expect(result.data["dossier"]).toMatchObject({
			id: dossierId,
			title: "Linked dossier",
		});
	});

	it("leaves a relation into a collection the key cannot read as its id", async () => {
		const result = await withoutDossiers.call("readCasefile", {
			id: casefileId,
		});

		expect(result.isError).toBe(false);
		expect(result.data["dossier"]).toBe(dossierId);
	});
});
