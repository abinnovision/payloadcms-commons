import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { migrate, seedLegacyKey } from "./helpers/legacy.js";
import { bootPayload } from "./helpers/payload.js";
import { MCPX_CONNECTIONS_SLUG } from "../../src/index.js";
import { down, up } from "../../src/migrations/index.js";

import type { Booted } from "./helpers/payload.js";

/**
 * Payload's migrate CLI boots with `disableOnInit`, and `prodMigrations` run
 * before `onInit`, so the migration must not depend on it.
 */
describe("the migration without onInit", () => {
	let booted: Booted;

	beforeAll(async () => {
		booted = await bootPayload({
			key: "mcpx-integration-migration-no-init",
			disableOnInit: true,
		});
	});

	afterAll(async () => {
		await booted.payload.destroy();
	});

	it("runs up and down", async () => {
		const { payload } = booted;
		const count = async () =>
			(
				await payload.count({
					collection: MCPX_CONNECTIONS_SLUG as never,
					where: { source: { equals: "legacyKey" } },
					overrideAccess: true,
				})
			).totalDocs;
		const user = await payload.create({
			collection: "users",
			data: { email: "no-init@example.com", password: "legacy-secret" },
			overrideAccess: true,
		});

		await seedLegacyKey(payload, "mcpx-api-keys", user.id, {
			label: "no-init",
			capabilities: { collections: { pages: { read: true } } },
		});

		await up(migrate(payload));
		expect(await count()).toBe(1);

		await down(migrate(payload));
		expect(await count()).toBe(0);
	});
});
