import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpClient, responseText } from "./helpers/mcp.js";
import { bootPayload, seedConnection } from "./helpers/payload.js";
import { MCPX_CONNECTIONS_SLUG } from "../../src/index.js";

import type { CallResult } from "./helpers/mcp.js";
import type { Booted } from "./helpers/payload.js";

const CACHE_KEY = "mcpx-integration-unexposed";

const NOTE_TITLE = "unexposed note title";
const USER_EMAIL = "unexposed-owner@example.com";
const CONNECTION_NAME = "unexposed connection name";

const refused = (result: CallResult): boolean =>
	result.isError || result.rpcError !== undefined;

describe("collections the config does not expose", () => {
	let booted: Booted;
	let plainKey: string;
	let forgedKey: string;
	let targets: Record<string, number | string>;

	beforeAll(async () => {
		booted = await bootPayload({
			key: CACHE_KEY,
			plugin: {
				collections: {
					pages: true,
					posts: { access: { publish: false } },
					tags: { access: { update: false } },
				},
			},
		});

		const { payload } = booted;
		const plain = await seedConnection(payload, {
			user: { email: USER_EMAIL },
		});

		plainKey = plain.key;
		forgedKey = (await seedConnection(payload, { scopes: "publish delete" }))
			.key;

		await payload.update({
			collection: MCPX_CONNECTIONS_SLUG as never,
			id: plain.connectionId,
			data: { name: CONNECTION_NAME },
			overrideAccess: true,
		});

		const note = await payload.create({
			collection: "notes",
			data: { title: NOTE_TITLE },
			draft: true,
			overrideAccess: true,
		});

		targets = {
			notes: note.id,
			users: plain.userId,
			[MCPX_CONNECTIONS_SLUG]: plain.connectionId,
		};
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	/**
	 * Everything a write could have touched, read past access control.
	 */
	const snapshot = async (): Promise<unknown> => {
		const { payload } = booted;
		const read = (collection: string) =>
			payload.find({
				collection: collection as never,
				draft: true,
				overrideAccess: true,
				showHiddenFields: true,
				pagination: false,
				// The user's connections are compared below, without their last use.
				joins: false,
			});

		return {
			notes: (await read("notes")).docs,
			noteVersions: (
				await payload.findVersions({
					collection: "notes",
					overrideAccess: true,
					pagination: false,
				})
			).docs,
			users: (await read("users")).docs,
			// Authenticating records the last use on the connection itself.
			connections: (await read(MCPX_CONNECTIONS_SLUG)).docs.map(
				({ lastUsedAt: _lastUsedAt, updatedAt: _updatedAt, ...rest }) => rest,
			),
		};
	};

	const callsFor = (
		slug: string,
	): { name: string; args: Record<string, unknown> }[] => {
		const id = targets[slug];
		const field =
			slug === "users" ? "/email" : slug === "notes" ? "/title" : "/name";

		return [
			{ name: "describeSchema", args: { collection: slug } },
			{ name: "findDocuments", args: { collection: slug } },
			{ name: "getDocument", args: { collection: slug, id } },
			{ name: "findVersions", args: { collection: slug, id } },
			{
				name: "patchDocument",
				args: {
					collection: slug,
					id,
					locale: "en",
					patches: [{ op: "replace", path: field, value: "overwritten" }],
				},
			},
			{
				name: "createDocument",
				args: {
					collection: slug,
					locale: "en",
					data:
						slug === "users"
							? { email: "minted@example.com", password: "minted-secret" }
							: { title: "minted", name: "minted" },
				},
			},
			{
				name: "validateDocument",
				args: { collection: slug, id, locale: "en" },
			},
			{ name: "publishDocument", args: { collection: slug, id } },
		];
	};

	it("authenticates the forged scopes and lists only exposed collections", async () => {
		const { isError, data } = await createMcpClient(booted, forgedKey).call(
			"listCapabilities",
		);
		const slugs = (data["collections"] as { slug: string }[]).map(
			(entry) => entry.slug,
		);

		expect(isError).toBe(false);
		expect(slugs.sort()).toEqual(["pages", "posts", "tags"]);
	});

	for (const [variant, keyOf] of [
		["a connection on everything", () => plainKey],
		["a connection whose scopes name the slug", () => forgedKey],
	] as const) {
		for (const slug of ["users", MCPX_CONNECTIONS_SLUG, "notes"]) {
			it(`refuses every builtin tool on ${slug} for ${variant}`, async () => {
				const before = await snapshot();

				for (const call of callsFor(slug)) {
					const result = await createMcpClient(booted, keyOf()).call(
						call.name,
						call.args,
					);
					const text = responseText(result);

					expect(result.status).toBe(200);
					expect(refused(result), `${call.name}: ${text}`).toBe(true);
					expect(text).not.toContain(NOTE_TITLE);
					expect(text).not.toContain(USER_EMAIL);
					expect(text).not.toContain(CONNECTION_NAME);
				}

				expect(await snapshot()).toEqual(before);
			});
		}
	}
});
