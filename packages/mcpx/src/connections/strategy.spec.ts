import { describe, expect, it, vi } from "vitest";

import { hashApiKey } from "../keys.js";
import { connectionAuthOf, createMcpxStrategy } from "./strategy.js";
import { formatGrantToken } from "./tokens.js";

import type { NormalizedOptions } from "../options.js";
import type { Payload } from "payload";

const TOKEN = formatGrantToken("at", 1, `${"a".repeat(42)}_`);

const setup = () => {
	const options = {
		marked: new WeakSet<Headers>(),
		oauth: {},
	} as unknown as NormalizedOptions;
	const findByID = vi.fn(() => Promise.resolve(null));
	const payload = {
		findByID,
		collections: {},
		db: { defaultIDType: "number" },
	} as unknown as Payload;
	const headers = new Headers({ authorization: `Bearer ${TOKEN}` });
	const authenticate = (marked: Headers) =>
		createMcpxStrategy(options).authenticate({
			headers: marked,
			payload,
		});

	return { options, findByID, headers, authenticate };
};

describe("createMcpxStrategy", () => {
	it("answers no unmarked headers and reads nothing for them", async () => {
		const { findByID, headers, authenticate } = setup();

		await expect(authenticate(headers)).resolves.toEqual({ user: null });
		expect(findByID).not.toHaveBeenCalled();
	});

	it("does not answer a copy of marked headers", async () => {
		const { options, findByID, headers, authenticate } = setup();

		options.marked.add(headers);

		await expect(authenticate(new Headers(headers))).resolves.toEqual({
			user: null,
		});
		expect(findByID).not.toHaveBeenCalled();
	});

	it("looks the token's connection up for marked headers", async () => {
		const { options, findByID, headers, authenticate } = setup();

		options.marked.add(headers);

		await expect(authenticate(headers)).resolves.toEqual({ user: null });
		expect(findByID).toHaveBeenCalledOnce();
	});
});

describe("createMcpxStrategy with a 2.x key", () => {
	const KEY = "k".repeat(43);

	const legacySetup = (row: Record<string, unknown> | undefined) => {
		const options = {
			marked: new WeakSet<Headers>(),
			userCollection: "users",
			collections: [],
			globals: [],
			tools: [],
			presets: {},
		} as unknown as NormalizedOptions;
		const find = vi.fn(() => Promise.resolve({ docs: row ? [row] : [] }));
		const warn = vi.fn();
		const updateOne = vi.fn(() => Promise.resolve());
		const payload = {
			secret: "secret",
			collections: {},
			find,
			findByID: vi.fn(() => Promise.resolve({ id: 7 })),
			logger: { warn },
			db: { updateOne },
		} as unknown as Payload;
		const headers = new Headers({ authorization: `Bearer ${KEY}` });

		options.marked.add(headers);

		const authenticate = () =>
			createMcpxStrategy(options).authenticate({ headers, payload });

		return { find, warn, updateOne, authenticate };
	};

	it("looks the key up by its slot and attaches its connection", async () => {
		const { find, warn, updateOne, authenticate } = legacySetup({
			id: 11,
			user: 7,
			source: "legacyKey",
			preset: "read",
		});

		const { user } = await authenticate();
		await authenticate();

		expect(find).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					slot: { in: [`legacy:${hashApiKey("secret", KEY)}`] },
				},
				trash: true,
			}),
		);
		expect(user).toMatchObject({ id: 7, _strategy: "mcpx" });
		expect(connectionAuthOf(user)?.principal).toBe("connection:11");
		expect(warn).toHaveBeenCalledOnce();
		expect(updateOne).toHaveBeenCalled();
	});

	it("refuses a trashed row without a deprecation warning", async () => {
		const { warn, authenticate } = legacySetup({
			id: 12,
			user: 7,
			source: "legacyKey",
			preset: "read",
			deletedAt: "2026-01-01T00:00:00.000Z",
		});

		await expect(authenticate()).resolves.toEqual({ user: null });
		expect(warn).not.toHaveBeenCalled();
	});

	it("refuses a row of another source", async () => {
		const { authenticate } = legacySetup({
			id: 13,
			user: 7,
			source: "apiKey",
			preset: "read",
		});

		await expect(authenticate()).resolves.toEqual({ user: null });
	});

	it("refuses a key without a row and asks for the migration once", async () => {
		const { warn, authenticate } = legacySetup(undefined);

		await expect(authenticate()).resolves.toEqual({ user: null });
		await authenticate();

		expect(warn).toHaveBeenCalledOnce();
		expect(String(warn.mock.calls[0])).toContain("migration");
	});
});
