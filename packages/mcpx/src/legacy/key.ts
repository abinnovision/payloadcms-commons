import { hashApiKey } from "../keys.js";

import type { Payload } from "payload";

// A 2.x key: 32 random bytes in base64url.
const LEGACY_KEY = /^[A-Za-z0-9_-]{43}$/;

/**
 * The connection slot of a 2.x key whose HMAC index is `keyIndex`.
 */
export const legacySlot = (keyIndex: string): string => `legacy:${keyIndex}`;

/**
 * The slots a bearer token would occupy as a migrated 2.x key, one per secret
 * of the keyring (Payload 4) or under `secret` alone (Payload 3), or `[]`
 * where it does not look like one.
 */
export const legacySlots = (payload: Payload, token: string): string[] => {
	if (!LEGACY_KEY.test(token)) {
		return [];
	}

	const { encryptionKeyring } = payload as {
		encryptionKeyring?: { all: { legacyKey: string }[] };
	};
	const secrets = encryptionKeyring
		? encryptionKeyring.all.map((entry) => entry.legacyKey)
		: [payload.secret];

	return secrets.map((secret) => legacySlot(hashApiKey(secret, token)));
};
