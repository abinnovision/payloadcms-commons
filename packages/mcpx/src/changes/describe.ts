import { NotFound } from "payload";

import { changeEnv, evaluateChangeSet } from "./evaluate.js";
import { labelPath } from "./label-path.js";
import { CHANGE_SET_SCHEMA } from "./protocol.js";
import { refPlaceholder } from "./refs.js";
import {
	documentTitle,
	entityLabel,
	plainText,
	renderElement,
	renderValue,
} from "./render-value.js";
import { isPlainObject } from "../guards.js";
import { splitPath, stripAdminHidden } from "../schema/index.js";
import { readDraft, sameInstant } from "../tools/document.js";
import { documentLinks } from "../tools/links.js";
import { diffDocuments } from "../tools/versions.js";

import type { EvaluatedOperation } from "./evaluate.js";
import type { LabelledPointer } from "./label-path.js";
import type { McpxAgentText, McpxChangeSet } from "./protocol.js";
import type { RenderContext } from "./render-value.js";
import type { DocumentId, EntityRef } from "../entity.js";
import type { NormalizedOptions } from "../options.js";
import type { McpxBuiltinEnv, McpxUser } from "../types.js";
import type { PublishBlocker } from "../write/publish-blockers.js";
import type { Payload } from "payload";
import type { Operation } from "rfc6902";

export interface McpxDisplayValue {
	/**
	 * In the reviewer's language.
	 */
	text: string;
	/**
	 * The reviewer may not read this value.
	 */
	hidden?: true;
}

export type McpxFieldChange = {
	/**
	 * Into the document, e.g. "/title".
	 */
	pointer: string;
	/**
	 * The label path, e.g. "Items > Row 2 > Heading".
	 */
	field: string;
	locale?: string;
} & (
	| { kind: "added" | "set"; after: McpxDisplayValue }
	| { kind: "changed"; before: McpxDisplayValue; after: McpxDisplayValue }
	| { kind: "cleared" | "removed"; before: McpxDisplayValue }
);

export interface McpxDescribedDocument {
	id?: DocumentId;
	title?: string;
	adminUrl?: string;
}

/**
 * Per op, in set order.
 */
export type McpxOperationDescription = {
	entity: EntityRef & { label: string };
	/**
	 * Written by the agent. Untrusted.
	 */
	agentSummary: string;
	stale?: true;
	publishBlockers?: readonly PublishBlocker[];
} & (
	| {
			kind: "action";
			document?: McpxDescribedDocument;
			action: {
				name: string;
				description: string;
				args: readonly McpxFieldChange[];
			};
	  }
	| {
			kind: "create" | "update";
			document: McpxDescribedDocument;
			changes: readonly McpxFieldChange[];
	  }
	| { kind: "delete"; document: McpxDescribedDocument }
);

export interface McpxChangeDescription {
	/**
	 * Deterministic, from the change set.
	 */
	title: string;
	operations: readonly McpxOperationDescription[];
	warnings: readonly string[];
	agent: McpxAgentText & { untrusted: true };
}

const HIDDEN: McpxDisplayValue = { text: "(hidden)", hidden: true };

interface Sides {
	before: Record<string, unknown>;
	after: Record<string, unknown>;
	/**
	 * The document as the reviewer reads it, `undefined` where it cannot.
	 * Top-level fields the privileged read has and this one lacks are hidden.
	 */
	readable: Record<string, unknown> | undefined;
	isNew: boolean;
}

const display = async (
	ctx: RenderContext,
	place: LabelledPointer,
	value: unknown,
	hidden: boolean,
): Promise<McpxDisplayValue> => {
	if (hidden) {
		return HIDDEN;
	}

	const text =
		place.element && place.rest.length === 0
			? await renderElement(ctx, place.element, value)
			: await renderValue(ctx, place.field, value);

	return { text };
};

const valueAt = (doc: unknown, pointer: string): unknown =>
	splitPath(pointer).reduce<unknown>(
		(value, segment) =>
			Array.isArray(value)
				? value[Number(segment)]
				: isPlainObject(value)
					? value[segment]
					: undefined,
		doc,
	);

/*
 * The diff of one op as field changes. Ops inside a rich text field collapse
 * into one change of its plain text.
 */
const fieldChanges = async (
	ctx: RenderContext,
	ref: EntityRef,
	sides: Sides,
	locale: string | undefined,
): Promise<McpxFieldChange[]> => {
	const { config } = ctx.req.payload;
	const before = stripAdminHidden(config, ref, sides.before);
	const after = stripAdminHidden(config, ref, sides.after);
	const appended = new Map<string, number>();
	// An append (`/-`) is named by the index it lands on.
	const ops: Operation[] = diffDocuments(before, after).map((op) => {
		if (op.op !== "add" || !op.path.endsWith("/-")) {
			return op;
		}

		const parent = op.path.slice(0, -2);
		const current = valueAt(before, parent);
		const index =
			(Array.isArray(current) ? current.length : 0) +
			(appended.get(parent) ?? 0);

		appended.set(parent, (appended.get(parent) ?? 0) + 1);

		return { ...op, path: `${parent}/${String(index)}` };
	});
	const changes: McpxFieldChange[] = [];
	const richText = new Set<string>();

	const isHidden = (pointer: string): boolean => {
		if (sides.isNew) {
			return false;
		}

		const [top] = splitPath(pointer);

		return (
			sides.readable === undefined ||
			(top !== undefined &&
				Object.hasOwn(sides.before, top) &&
				!Object.hasOwn(sides.readable, top))
		);
	};

	for (const op of ops) {
		const place = labelPath(
			config,
			ref,
			op.op === "remove" ? before : after,
			op.path,
			ctx.language,
		);
		const { field } = place;
		const localized =
			locale !== undefined && field && "localized" in field && field.localized
				? { locale }
				: {};
		const hidden = isHidden(op.path);

		if (field?.type === "richText") {
			if (richText.has(place.fieldPointer)) {
				continue;
			}

			richText.add(place.fieldPointer);

			const from = plainText(valueAt(before, place.fieldPointer));
			const to = plainText(valueAt(after, place.fieldPointer));
			const show = (text: string): McpxDisplayValue =>
				hidden ? HIDDEN : { text };
			const common = {
				pointer: place.fieldPointer,
				field: place.labels.join(" > "),
				...localized,
			};

			changes.push(
				from === ""
					? { ...common, kind: "set", after: show(to) }
					: to === ""
						? { ...common, kind: "cleared", before: show(from) }
						: {
								...common,
								kind: "changed",
								before: show(from),
								after: show(to),
							},
			);
			continue;
		}

		const common = {
			pointer: op.path,
			field: place.labels.join(" > ") || op.path,
			...localized,
		};
		const element = place.rest.length > 0 || place.element !== undefined;
		const previous = valueAt(before, op.path);

		if (op.op === "remove") {
			changes.push({
				...common,
				kind: element ? "removed" : "cleared",
				before: await display(ctx, place, previous, hidden),
			});
			continue;
		}

		if (op.op !== "add" && op.op !== "replace") {
			continue;
		}

		const next = await display(ctx, place, op.value, hidden);

		if (op.op === "add" && element) {
			changes.push({ ...common, kind: "added", after: next });
		} else if (previous === undefined || previous === null) {
			changes.push({ ...common, kind: "set", after: next });
		} else if (op.value === null || op.value === undefined) {
			changes.push({
				...common,
				kind: "cleared",
				before: await display(ctx, place, previous, hidden),
			});
		} else {
			changes.push({
				...common,
				kind: "changed",
				before: await display(ctx, place, previous, hidden),
				after: next,
			});
		}
	}

	return changes;
};

const readableDoc = async (
	env: McpxBuiltinEnv,
	entry: EvaluatedOperation,
): Promise<Record<string, unknown> | undefined> => {
	if (!entry.target) {
		return undefined;
	}

	try {
		return await readDraft(env, {
			target: entry.target,
			locale: entry.locale,
			trash: entry.operation.tool === "deleteDocument",
		});
	} catch (error) {
		if (error instanceof NotFound) {
			return undefined;
		}

		throw error;
	}
};

const describedDocument = async (
	env: McpxBuiltinEnv,
	entry: EvaluatedOperation,
	readable: Record<string, unknown> | undefined,
): Promise<McpxDescribedDocument> => {
	if (entry.operation.tool === "createDocument") {
		const title = documentTitle(entry.entity.config, entry.after);

		return title === undefined ? {} : { title };
	}

	const { target } = entry;

	if (!target) {
		return {};
	}

	const title = documentTitle(target.config, readable);
	const links = await documentLinks(env.req, {
		target,
		doc: readable ?? (target.kind === "collection" ? { id: target.id } : {}),
		locale: entry.locale,
	});

	return {
		...(target.kind === "collection" ? { id: target.id } : {}),
		...(title === undefined ? {} : { title }),
		adminUrl: links.adminUrl,
	};
};

const isStale = (entry: EvaluatedOperation): boolean => {
	const { operation, before } = entry;
	const expected =
		operation.tool === "runAction"
			? operation.base?.updatedAt
			: operation.tool === "createDocument"
				? undefined
				: operation.args.expectedUpdatedAt;

	return expected !== undefined && !sameInstant(before["updatedAt"], expected);
};

const describeOperation = async (
	env: McpxBuiltinEnv,
	ctx: RenderContext,
	entry: EvaluatedOperation,
): Promise<McpxOperationDescription> => {
	const readable = await readableDoc(env, entry);
	const shared = {
		entity: {
			kind: entry.entity.kind,
			slug: entry.entity.slug,
			label: entityLabel(entry.entity, ctx.language),
		},
		agentSummary: entry.operation.summary,
		...(isStale(entry) ? { stale: true as const } : {}),
	};
	const document = await describedDocument(env, entry, readable);
	const ref = { kind: entry.entity.kind, slug: entry.entity.slug };

	switch (entry.operation.tool) {
		case "createDocument":
		case "patchDocument":
			return {
				...shared,
				kind: entry.operation.tool === "createDocument" ? "create" : "update",
				document,
				changes: await fieldChanges(
					ctx,
					ref,
					{
						before: entry.before,
						after: entry.after,
						readable,
						isNew: entry.operation.tool === "createDocument",
					},
					entry.locale,
				),
			};
		case "deleteDocument":
			return { ...shared, kind: "delete", document };
		case "runAction": {
			const action = entry.action!;
			const input = entry.operation.args.args ?? {};
			const args: McpxFieldChange[] = [];

			for (const [name, value] of Object.entries(input)) {
				const field = action.fields.find(
					(candidate) => "name" in candidate && candidate.name === name,
				);
				// eslint-disable-next-line no-await-in-loop
				const text = await renderValue(ctx, field, value);

				args.push({
					pointer: `/${name}`,
					field:
						field && "label" in field && typeof field.label === "string"
							? field.label
							: name,
					kind: "set",
					after: { text },
				});
			}

			return {
				...shared,
				kind: "action",
				...(entry.target ? { document } : {}),
				action: { name: action.name, description: action.description, args },
			};
		}
	}
};

const warningsOf = (
	env: McpxBuiltinEnv,
	ctx: RenderContext,
	evaluated: readonly EvaluatedOperation[],
): string[] =>
	evaluated.flatMap((entry) => {
		const n = String(entry.index + 1);
		const exposed = (
			entry.entity.kind === "collection"
				? env.exposure.collections
				: env.exposure.globals
		).find((entity) => entity.slug === entry.entity.slug);
		const label = entityLabel(entry.entity, ctx.language);

		switch (entry.operation.tool) {
			case "runAction":
				return [
					`Operation ${n} runs an action. Its effects outside the database cannot be undone.`,
				];
			case "deleteDocument":
				return entry.entity.kind === "collection" && !entry.entity.config.trash
					? [`Operation ${n} deletes permanently: ${label} has no trash.`]
					: [];
			default:
				return exposed?.liveWrite
					? [`Operation ${n} changes ${label} live: it has no drafts.`]
					: [];
		}
	});

/**
 * Describes `changeSet` to `user`, the reviewer: each op from the schema and
 * the current documents, read as the reviewer, with agent text kept apart.
 */
export const describeWith = async (
	payload: Payload,
	options: NormalizedOptions,
	args: { changeSet: McpxChangeSet; user: McpxUser },
): Promise<McpxChangeDescription> => {
	const changeSet = CHANGE_SET_SCHEMA.parse(args.changeSet);
	const { origin } = changeSet;
	const env = await changeEnv(payload, options, {
		user: args.user,
		principal: origin.principal,
		scopes: origin.scopes,
		allow: origin.allow,
		change: { phase: "describe" },
		locale: origin.locale,
		fallbackLocale: origin.fallbackLocale,
	});
	const evaluation = await evaluateChangeSet(env, changeSet.operations, {
		checkAccess: false,
	});
	const ctx: RenderContext = {
		req: env.req,
		language: env.req.i18n,
		refs: new Map(
			changeSet.operations.flatMap((operation, index) => {
				if (operation.tool !== "createDocument") {
					return [];
				}

				const collection = payload.collections[operation.args.collection];
				const label = collection
					? entityLabel(
							{
								kind: "collection",
								slug: collection.config.slug,
								config: collection.config,
							},
							env.req.i18n,
						)
					: operation.args.collection;

				return [
					[
						refPlaceholder(payload, operation.args.collection, index),
						`new ${label} from operation ${String(index + 1)}`,
					],
				];
			}),
		),
	};
	const evaluated = evaluation.operations.filter(
		(entry): entry is EvaluatedOperation => entry !== undefined,
	);
	const operations: McpxOperationDescription[] = [];

	for (const entry of evaluated) {
		// eslint-disable-next-line no-await-in-loop
		operations.push(await describeOperation(env, ctx, entry));
	}

	return {
		title: changeSet.title,
		operations,
		warnings: [
			...warningsOf(env, ctx, evaluated),
			...evaluation.problems.map(
				(problem) =>
					`Operation ${String((problem.index ?? 0) + 1)} cannot be described: ${problem.message}`,
			),
		],
		agent: { ...changeSet.agent, untrusted: true },
	};
};
