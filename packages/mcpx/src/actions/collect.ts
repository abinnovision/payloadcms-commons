import { flattenAllFields, sanitizeFields } from "payload";

import { actionOf } from "../action.js";
import { fail } from "../guards.js";

import type { ActionMethod, McpxAction, McpxActionMeta } from "../action.js";
import type { NormalizedOptions } from "../options.js";
import type {
	Config,
	Endpoint,
	Field,
	FlattenedField,
	SanitizedConfig,
} from "payload";

const METHODS: readonly string[] = ["get", "post", "put", "patch", "delete"];

const LEAF_TYPES: readonly string[] = [
	"text",
	"textarea",
	"number",
	"checkbox",
	"select",
	"radio",
	"email",
	"date",
	"json",
	"code",
];

// Fields that need a database, or are localized, have no meaning as arguments.
const assertFieldTypes = (fields: Field[], where: string): void => {
	for (const field of fields) {
		const label = "name" in field ? `"${field.name}"` : `of type ${field.type}`;

		if ("localized" in field && field.localized) {
			fail(`${where} declares the localized field ${label}.`);
		}

		if (field.type === "group" || field.type === "array") {
			assertFieldTypes(field.fields, where);
		} else if (!LEAF_TYPES.includes(field.type)) {
			fail(
				`${where} declares field ${label} of type ${field.type}. Actions take ${LEAF_TYPES.join(", ")}, group and array.`,
			);
		}
	}
};

/*
 * Keyed by the declared array, so a second `onInit` (HMR) reuses the result
 * instead of sanitizing fields Payload already wrapped.
 */
const sanitized = new WeakMap<Field[], FlattenedField[]>();

const sanitizedFields = async (
	config: SanitizedConfig,
	fields: Field[] | undefined,
): Promise<FlattenedField[]> => {
	if (fields === undefined) {
		return [];
	}

	let flattened = sanitized.get(fields);

	if (!flattened) {
		// Payload 3 sanitizes asynchronously, Payload 4 synchronously.
		const result = await sanitizeFields({
			// The sanitized config passes for a raw one at runtime.
			config: config as unknown as Config,
			fields,
			parentIsLocalized: false,
			validRelationships: [],
		});

		flattened = flattenAllFields({ fields: result });
		sanitized.set(fields, flattened);
	}

	return flattened;
};

// Only `:id` is routed; it makes a collection action a document action.
const scopeOf = (
	kind: McpxAction["kind"],
	path: string,
	where: string,
): McpxAction["scope"] => {
	const segments = path.split("/");
	const refused = segments.find(
		(segment) =>
			segment.includes("*") ||
			(segment.startsWith(":") && (segment !== ":id" || kind === "global")),
	);

	if (refused !== undefined) {
		fail(
			`${where} has the path segment "${refused}". Actions take only ":id", on collection endpoints.`,
		);
	}

	if (kind === "global") {
		return "global";
	}

	return segments.includes(":id") ? "document" : "collection";
};

const actionsOf = async (
	config: SanitizedConfig,
	entity: {
		kind: McpxAction["kind"];
		slug: string;
		endpoints: Endpoint[] | false | undefined;
	},
): Promise<McpxAction[]> => {
	const { kind, slug } = entity;
	const names = new Set<string>();
	const actions: McpxAction[] = [];

	for (const endpoint of Array.isArray(entity.endpoints)
		? entity.endpoints
		: []) {
		const where = `${kind === "collection" ? "Collection" : "Global"} "${slug}" endpoint "${endpoint.method.toUpperCase()} ${endpoint.path}"`;
		const meta: McpxActionMeta | undefined = actionOf(endpoint, where);

		if (meta === undefined) {
			continue;
		}

		const method = endpoint.method.toLowerCase();

		if (!METHODS.includes(method)) {
			fail(`${where} uses ${method}. Actions take ${METHODS.join(", ")}.`);
		}

		const requires = meta.requires ?? "update";

		if (kind === "global" && (requires === "delete" || requires === "create")) {
			fail(
				`${where} has requires: "${requires}", but globals cannot be ${requires}d.`,
			);
		}

		if (names.has(meta.name)) {
			fail(`${where} reuses the action name "${meta.name}".`);
		}

		names.add(meta.name);
		assertFieldTypes(meta.fields ?? [], where);

		actions.push({
			kind,
			slug,
			name: meta.name,
			description: meta.description,
			scope: scopeOf(kind, endpoint.path, where),
			method: method as ActionMethod,
			requires,
			access: meta.access,
			// eslint-disable-next-line no-await-in-loop
			fields: await sanitizedFields(config, meta.fields),
			handler: endpoint.handler,
		});
	}

	return actions;
};

/**
 * The actions of exposed collections and globals, and a note for each. While
 * `actions` is off, none, and one note where annotated endpoints exist.
 */
export const collectActions = async (
	config: SanitizedConfig,
	options: Pick<
		NormalizedOptions,
		"actionsEnabled" | "collections" | "globals"
	>,
): Promise<{ actions: McpxAction[]; notes: string[] }> => {
	const root = config.endpoints.find(
		(endpoint) => endpoint.custom?.["mcpx"] !== undefined,
	);

	if (root !== undefined) {
		fail(
			`Root endpoint "${root.path}" has custom.mcpx. Actions live on collection and global endpoints only.`,
		);
	}

	const exposed = (slugs: { slug: string }[], slug: string): boolean =>
		slugs.some((entity) => entity.slug === slug);
	const entities = [
		...config.collections
			.filter(({ slug }) => exposed(options.collections, slug))
			.map(({ slug, endpoints }) => ({
				kind: "collection" as const,
				slug,
				endpoints,
			})),
		...config.globals
			.filter(({ slug }) => exposed(options.globals, slug))
			.map(({ slug, endpoints }) => ({
				kind: "global" as const,
				slug,
				endpoints,
			})),
	];

	if (!options.actionsEnabled) {
		const annotated = entities
			.flatMap(({ endpoints }) => (Array.isArray(endpoints) ? endpoints : []))
			.filter((endpoint) => endpoint.custom?.["mcpx"] !== undefined).length;

		return {
			actions: [],
			notes:
				annotated === 0
					? []
					: [
							`${String(annotated)} annotated ${annotated === 1 ? "endpoint is" : "endpoints are"} ignored. Set actions: true to expose them through runAction.`,
						],
		};
	}

	const actions: McpxAction[] = [];

	for (const entity of entities) {
		// eslint-disable-next-line no-await-in-loop
		actions.push(...(await actionsOf(config, entity)));
	}

	return {
		actions,
		notes: actions.map(
			(action) =>
				`Action "${action.name}" on ${action.kind} "${action.slug}": ${action.scope}, ${action.method.toUpperCase()}, requires ${action.requires}.`,
		),
	};
};
