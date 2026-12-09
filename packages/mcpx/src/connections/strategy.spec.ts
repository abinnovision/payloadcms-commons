import { describe, expect, it, vi } from "vitest";

import { createMcpxStrategy } from "./strategy.js";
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
