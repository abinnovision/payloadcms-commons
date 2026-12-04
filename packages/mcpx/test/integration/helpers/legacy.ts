import { generateApiKey, hashApiKey } from "../../../src/keys.js";

import type { McpxMigrationArgs } from "../../../src/migrations/index.js";
import type { Payload, PayloadRequest } from "payload";

// The local API fills in the rest of a request it is handed.
export const migrate = (payload: Payload): McpxMigrationArgs => {
	const req: Partial<PayloadRequest> = {};

	return { payload, req: req as PayloadRequest };
};

/**
 * Stores a 2.x key through the adapter, as 2.1.0 left it, and returns its
 * plaintext. `secret` is the HMAC key its index was made with.
 */
export const seedLegacyKey = async (
	payload: Payload,
	slug: string,
	userId: number | string,
	args: {
		label: string;
		capabilities: Record<string, unknown>;
		enabled?: boolean;
		expiresAt?: string;
		secret?: string;
	},
): Promise<string> => {
	const key = generateApiKey();

	await payload.db.create({
		collection: slug,
		data: {
			user: userId,
			label: args.label,
			enabled: args.enabled ?? true,
			expiresAt: args.expiresAt ?? null,
			apiKeyIndex: hashApiKey(args.secret ?? payload.secret, key),
			capabilities: args.capabilities,
		},
	});

	return key;
};
