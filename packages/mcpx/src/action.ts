import { InvalidConfiguration } from "payload";

import { isPlainObject } from "./guards.js";

import type { Field, FlattenedField, PayloadHandler } from "payload";

/**
 * What an endpoint declares under `custom.mcpx` to become an action. Typed
 * with `satisfies McpxActionMeta`, since `Endpoint.custom` is untyped.
 */
export interface McpxActionMeta {
	/**
	 * camelCase, unique per collection or global.
	 */
	name: string;
	description: string;
	/**
	 * The operation on the entity a connection needs to run it. Default `write`.
	 */
	requires?: "delete" | "read" | "write";
	/**
	 * The arguments, as Payload fields of types that need no database: text,
	 * textarea, number, checkbox, select, radio, email, date, json, code, and
	 * group or array of those. None of them localized.
	 */
	fields?: Field[];
}

export type ActionMethod = "delete" | "get" | "patch" | "post" | "put";

/**
 * An action collected at `onInit`. `document` actions take an `id`.
 */
export interface McpxAction {
	kind: "collection" | "global";
	slug: string;
	name: string;
	description: string;
	scope: "collection" | "document" | "global";
	method: ActionMethod;
	requires: "delete" | "read" | "write";
	/**
	 * Sanitized and flattened. Empty where none are declared.
	 */
	fields: FlattenedField[];
	handler: PayloadHandler;
}

const ACTION_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9]*$/;

const REQUIRES: readonly unknown[] = ["read", "write", "delete"];

export const fail = (message: string): never => {
	throw new InvalidConfiguration(`[payloadcms-mcpx] ${message}`);
};

/**
 * The checked `custom.mcpx` of an endpoint, `undefined` where it has none.
 * `where` names the endpoint in errors.
 */
export const actionOf = (
	endpoint: { custom?: Record<string, unknown> | undefined },
	where: string,
): McpxActionMeta | undefined => {
	const meta: unknown = endpoint.custom?.["mcpx"];

	if (meta === undefined) {
		return undefined;
	}

	if (!isPlainObject(meta)) {
		return fail(`${where} has custom.mcpx that is not an object.`);
	}

	const { name, description, requires, fields } = meta;

	if (typeof name !== "string" || !ACTION_NAME_PATTERN.test(name)) {
		fail(
			`${where} needs custom.mcpx.name matching ${String(ACTION_NAME_PATTERN)}.`,
		);
	}

	if (typeof description !== "string" || description === "") {
		fail(`${where} needs a custom.mcpx.description.`);
	}

	if (requires === "publish") {
		fail(
			`${where} has requires: "publish". Actions cannot publish, as their writes are saved as drafts.`,
		);
	}

	if (requires !== undefined && !REQUIRES.includes(requires)) {
		fail(
			`${where} has requires: ${JSON.stringify(requires)}. Use "read", "write" or "delete".`,
		);
	}

	if (fields !== undefined && !Array.isArray(fields)) {
		fail(`${where} has custom.mcpx.fields that is not an array.`);
	}

	return meta as unknown as McpxActionMeta;
};
