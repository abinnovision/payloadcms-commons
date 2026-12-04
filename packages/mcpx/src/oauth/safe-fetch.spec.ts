import { describe, expect, it } from "vitest";

import { createClientMetadataFetch, guardLookup } from "./safe-fetch.js";

import type { LookupAddress } from "node:dns";
import type { LookupFunction } from "node:net";

const REFUSED = /not a public address/;

// undici wraps an error from `lookup` as the cause of its own.
const refusedOnLookup = (error: Error): boolean =>
	REFUSED.test((error.cause as Error).message);

// A stand-in for DNS answering every host with `answer`.
const stubLookup =
	(answer: string[]): LookupFunction =>
	(_hostname, options, callback) => {
		if (options.all) {
			callback(
				null,
				answer.map((address): LookupAddress => ({
					address,
					family: address.includes(":") ? 6 : 4,
				})),
			);
		} else {
			callback(null, answer[0]!, answer[0]!.includes(":") ? 6 : 4);
		}
	};

const resolve = (answer: string[], all: boolean) =>
	new Promise<Error | null>((done) => {
		guardLookup(stubLookup(answer))("client.test", { all }, (err) => {
			done(err);
		});
	});

const metadataUrl = (host = "client.test") => `https://${host}/oauth.json`;

describe("guardLookup", () => {
	describe.each([false, true])("with all: %s", (all) => {
		it.each([
			["loopback", "127.0.0.1"],
			["IPv6 loopback", "::1"],
			["private", "10.0.0.1"],
			["private 192.168", "192.168.1.10"],
			["link-local", "169.254.169.254"],
			["IPv6 link-local", "fe80::1"],
			["IPv4-mapped IPv6", "::ffff:127.0.0.1"],
			["unspecified", "0.0.0.0"],
			["IPv6 unspecified", "::"],
		])("refuses a %s address", async (_label, address) => {
			expect((await resolve([address], all))?.message).toMatch(REFUSED);
		});

		it("allows a public unicast address", async () => {
			expect(await resolve(["93.184.215.14"], all)).toBeNull();
		});
	});

	it("refuses all addresses when one of them is private", async () => {
		expect(
			(await resolve(["93.184.215.14", "10.0.0.1"], true))?.message,
		).toMatch(REFUSED);
	});
});

describe("createClientMetadataFetch", () => {
	it("refuses a host that resolves to 127.0.0.1", async () => {
		const fetchMetadata = createClientMetadataFetch({
			lookup: stubLookup(["127.0.0.1"]),
		});

		await expect(fetchMetadata(metadataUrl(), {})).rejects.toSatisfy(
			refusedOnLookup,
		);
	});

	it.each(["127.0.0.1", "[::1]", "[::ffff:10.0.0.1]"])(
		"refuses the literal address %s",
		async (host) => {
			const fetchMetadata = createClientMetadataFetch({
				lookup: stubLookup(["93.184.215.14"]),
			});

			await expect(fetchMetadata(metadataUrl(host), {})).rejects.toThrow(
				REFUSED,
			);
		},
	);

	it("refuses hosts outside clientMetadataHosts", async () => {
		const fetchMetadata = createClientMetadataFetch({
			hosts: ["allowed.test"],
			lookup: stubLookup(["127.0.0.1"]),
		});

		await expect(fetchMetadata(metadataUrl("other.test"), {})).rejects.toThrow(
			/not in oauth.clientMetadataHosts/,
		);
		// The allowed host gets past the list to the address check.
		await expect(
			fetchMetadata(metadataUrl("allowed.test"), {}),
		).rejects.toSatisfy(refusedOnLookup);
	});

	it("refuses the 61st fetch in a minute", async () => {
		// A private answer ends each fetch before it reaches the network.
		const fetchMetadata = createClientMetadataFetch({
			lookup: stubLookup(["10.0.0.1"]),
		});

		await Promise.all(
			Array.from({ length: 60 }, async () => {
				await expect(fetchMetadata(metadataUrl(), {})).rejects.toSatisfy(
					refusedOnLookup,
				);
			}),
		);

		await expect(fetchMetadata(metadataUrl(), {})).rejects.toThrow(
			/rate limit reached/,
		);
	});
});
