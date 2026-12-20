import { Forbidden } from "payload";

import {
	blockerFields,
	collectLocaleBlockers,
	documentSummary,
	readDraft,
	resolveDocument,
	staleReadResult,
	updateTarget,
	withRequestLocale,
} from "./document.js";
import { documentLinks } from "./links.js";
import {
	expectedUpdatedAtShape,
	idShape,
	localeOf,
	localeShape,
	reaches,
	entityShape,
} from "./shared.js";
import { allowsDocument } from "../access.js";
import { defineBuiltinTool } from "../define-tool.js";
import { isPlainObject, propOf } from "../guards.js";
import { jsonResult, toolError } from "../result.js";
import { hasScope } from "../scopes.js";
import { withPublishIntent } from "../write/publish-intent.js";
import { withTransaction } from "../write/transaction.js";

import type { DocumentRef } from "../entity.js";
import type { McpxBuiltinEnv } from "../types.js";

const DESCRIPTION = `Makes the current draft of one document or global public. Without "locale", and on a first publish, it covers every locale and is refused while any locale has publish blockers. With "locale" on a published document, only that locale is published and checked; other locales of localized fields stay as last published, and "otherLocaleBlockers" lists what they still lack. Call validateDocument first. "publishedLocales" lists what went live. There is no unpublish. The response links the document with "adminUrl" and "previewUrl".`;

const FIRST_PUBLISH_REFUSED = `Nothing was published. A first publish covers every locale, and some locales have publish blockers or could not be checked. Complete those locales, or publish from the admin panel.`;

const ALL_LOCALES_REFUSED = `Nothing was published, because some locales have publish blockers or could not be checked. Fix them, or pass "locale" to publish one locale.`;

/**
 * Whether any locale of the document is live. Payload 3 keeps one `_status`;
 * Payload 4 keeps one per locale where the entity has localized fields.
 */
const wasPublished = async (
	env: McpxBuiltinEnv,
	target: DocumentRef,
): Promise<boolean> => {
	const { payload } = env.req;
	const shared = {
		depth: 0,
		draft: false,
		locale: "all",
		overrideAccess: true,
		req: env.req,
		select: { _status: true as const },
	};

	const doc = await withRequestLocale(env.req, async () =>
		target.kind === "collection"
			? await payload.findByID({
					...shared,
					collection: target.slug,
					id: target.id,
					disableErrors: true,
				})
			: await payload.findGlobal({ ...shared, slug: target.slug }),
	);
	const status = propOf(doc, "_status");

	return (
		status === "published" ||
		(isPlainObject(status) && Object.values(status).includes("published"))
	);
};

/**
 * Publishes a draft. Available where the config exposes `publish` on an entity
 * with drafts and the connection has the `publish` scope.
 */
export const publishDocument = defineBuiltinTool({
	name: "publishDocument",
	description: DESCRIPTION,
	annotations: { destructiveHint: true, openWorldHint: false },
	available: (env) => reaches(env, "publish"),
	inputSchema: (env) => ({
		...entityShape(env, "publish"),
		...idShape(env, "publish"),
		...localeShape(env, { required: false }),
		...expectedUpdatedAtShape,
	}),
	handler: async ({ args, env }) => {
		const target = resolveDocument(env, args, "publish");
		/*
		 * Explicit, because Payload's local API assigns `req.locale` in place: a
		 * preceding patchDocument leaves its locale on the shared request, and an
		 * argument-free publish would otherwise inherit it.
		 */
		const locale = localeOf(env, args.locale);
		const { localization } = env;

		if (!hasScope(env.req, "publish")) {
			return toolError(
				"forbidden",
				`This connection may not publish in "${target.slug}". Reconnect with the Publish level.`,
			);
		}

		if (!(await allowsDocument(env.req, target, "publish"))) {
			throw new Forbidden(env.req.t);
		}

		return await withTransaction(env.req, async () => {
			const doc = await readDraft(env, { target, locale });
			const stale = staleReadResult(
				doc,
				args.expectedUpdatedAt,
				"The document changed since you read it. Read it again before publishing.",
			);

			if (stale) {
				return stale;
			}

			/*
			 * A publish without "locale", and the first publish of a document,
			 * cover every locale. Each locale is checked up front, so both majors
			 * refuse the same drafts.
			 */
			const firstPublish =
				localization !== null && !(await wasPublished(env, target));
			const everyLocale =
				localization && (args.locale === undefined || firstPublish)
					? localization.locales
					: undefined;

			if (everyLocale) {
				const check = await collectLocaleBlockers(env, target, everyLocale);

				if (check.blockers.length > 0 || check.unavailable) {
					return toolError(
						"invalid",
						firstPublish ? FIRST_PUBLISH_REFUSED : ALL_LOCALES_REFUSED,
						blockerFields(check, "publishBlockers"),
					);
				}
			}

			/*
			 * The marker alone requests the publish, and the draft guard writes
			 * `_status`. Neither goes through `buildWriteData`, which strips
			 * reserved fields and would leave nothing.
			 */
			await updateTarget(env, target, {
				data: withPublishIntent({}),
				draft: false,
				locale,
				...(everyLocale
					? { publishAllLocales: true }
					: { publishSpecificLocale: args.locale }),
			});

			const saved = await readDraft(env, {
				target,
				locale,
				privileged: true,
			});
			const summary = {
				...documentSummary(target, saved),
				...(await documentLinks(env.req, { target, doc: saved, locale })),
			};

			if (everyLocale) {
				return jsonResult({ ...summary, publishedLocales: everyLocale });
			}

			/*
			 * Advisory: the publish has landed, so a blocker elsewhere is reported
			 * and never turns it into a failure.
			 */
			const others = await collectLocaleBlockers(
				env,
				target,
				localization?.locales.filter((entry) => entry !== locale) ?? [],
			);

			return jsonResult({
				...summary,
				...(locale === undefined ? {} : { publishedLocales: [locale] }),
				...blockerFields(others, "otherLocaleBlockers"),
			});
		});
	},
});
