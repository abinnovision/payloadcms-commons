import ipaddr from "ipaddr.js";
import dns from "node:dns";
import { Agent, fetch } from "undici";

import type { LookupFunction } from "node:net";

const RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60_000;

// `process` turns an IPv4-mapped IPv6 address into its IPv4 address first.
const isUnicast = (address: string): boolean =>
	ipaddr.isValid(address) && ipaddr.process(address).range() === "unicast";

const refused = (host: string): Error =>
	new Error(
		`[payloadcms-mcpx] Refused to fetch client metadata from ${host}: not a public address.`,
	);

/**
 * Wraps `lookup` to fail when any resolved address, single or from
 * `{ all: true }`, is not public unicast.
 */
export const guardLookup =
	(lookup: LookupFunction): LookupFunction =>
	(hostname, options, callback) => {
		lookup(hostname, options, (err, address, family) => {
			const addresses = Array.isArray(address)
				? address.map((entry) => entry.address)
				: [address];

			if (!err && !addresses.every(isUnicast)) {
				callback(refused(hostname), address, family);

				return;
			}

			callback(err, address, family);
		});
	};

/**
 * The `fetchClientMetadata` for authlet: refuses hosts outside `hosts` when
 * set, more than 60 fetches a minute, and any host that is or resolves to an
 * address that is not public unicast. Redirects are not followed.
 */
export const createClientMetadataFetch = ({
	hosts,
	lookup = dns.lookup,
}: {
	hosts?: string[] | undefined;
	lookup?: LookupFunction;
} = {}) => {
	const agent = new Agent({
		connect: { lookup: guardLookup(lookup), minVersion: "TLSv1.3" },
	});
	const recent: number[] = [];

	return async (url: string, init: RequestInit): Promise<Response> => {
		const { host, hostname } = new URL(url);

		if (hosts && !hosts.includes(host)) {
			throw new Error(
				`[payloadcms-mcpx] Refused to fetch client metadata from ${host}: not in oauth.clientMetadataHosts.`,
			);
		}

		const now = Date.now();

		while ((recent[0] ?? Infinity) <= now - RATE_WINDOW_MS) {
			recent.shift();
		}

		if (recent.length >= RATE_LIMIT) {
			throw new Error(
				"[payloadcms-mcpx] Refused to fetch client metadata: rate limit reached.",
			);
		}

		recent.push(now);

		// A literal address never reaches `lookup`.
		const literal = hostname.replace(/^\[(.*)\]$/, "$1");

		if (ipaddr.isValid(literal) && !isUnicast(literal)) {
			throw refused(host);
		}

		// undici's own types match the global ones at runtime.
		return (await fetch(url, {
			...(init as object),
			dispatcher: agent,
			redirect: "manual",
		})) as unknown as Response;
	};
};
