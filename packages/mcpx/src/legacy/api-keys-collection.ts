import type { NormalizedOptions } from "../options.js";
import type { McpxExposedEntity } from "../types.js";
import type { CheckboxField, CollectionConfig, Field } from "payload";

const ENTITY_OPERATIONS = ["read", "write", "publish", "delete"] as const;

const checkbox = (name: string): CheckboxField => ({
	name,
	type: "checkbox",
	defaultValue: false,
});

/*
 * One group per exposed entity. `deleteUnattended` stands wherever `delete`
 * does: 2.x stored it only where the config allowed it, and an added column
 * keeps the ones that exist so the migration can report them.
 */
const entityGroups = (entities: McpxExposedEntity[]): Field[] =>
	entities.map((entity) => ({
		name: entity.fieldName,
		type: "group",
		fields: [
			...ENTITY_OPERATIONS.filter((operation) => entity[operation]),
			...(entity.delete ? ["deleteUnattended"] : []),
		].map(checkbox),
	}));

// 2.x always required `collections`, so an install exposing all has no 2.x keys.
const capabilityFields = (options: NormalizedOptions): Field[] => {
	if (options.exposeAll) {
		return [];
	}

	const groups = (
		[
			["collections", entityGroups(options.collections)],
			["globals", entityGroups(options.globals)],
			["tools", options.tools.map((tool) => checkbox(tool.name))],
		] as const
	)
		.filter(([, fields]) => fields.length > 0)
		.map(([name, fields]): Field => ({ name, type: "group", fields }));

	return groups.length > 0
		? [{ name: "capabilities", type: "group", fields: groups }]
		: [];
};

/**
 * The mcpx 2.x API key collection, kept hidden and read-only until 4.0 so the
 * exported migration can copy its keys into connections. Its stored fields
 * are those of 2.1.0, without hooks or UI: the database schema stays as it
 * was, and dropped capability columns can only narrow a copied key.
 */
export const createLegacyApiKeysCollection = (
	options: NormalizedOptions,
): CollectionConfig => {
	// Payload 4 defaults both on; the v3 config type has no `authorship` key.
	const lifecycle: object = { versions: false, authorship: false };
	const collection: CollectionConfig = {
		slug: options.legacyApiKeysSlug,
		...lifecycle,
		admin: { hidden: true },
		access: {
			create: () => false,
			read: () => false,
			update: () => false,
			delete: () => false,
		},
		fields: [
			{
				name: "user",
				type: "relationship",
				relationTo: options.userCollection,
				required: true,
			},
			{ name: "label", type: "text", required: true },
			{ name: "enabled", type: "checkbox", defaultValue: true },
			{ name: "expiresAt", type: "date" },
			{ name: "lastUsedAt", type: "date" },
			{ name: "apiKey", type: "text" },
			{ name: "apiKeyIndex", type: "text", hidden: true, index: true },
			...capabilityFields(options),
		],
	};

	return options.legacyApiKeys?.overrideCollection?.(collection) ?? collection;
};
