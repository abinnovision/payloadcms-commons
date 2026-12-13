import { createDocument } from "./create-document.js";
import { deleteDocument } from "./delete-document.js";
import { describeSchema } from "./describe-schema.js";
import { duplicateDocument } from "./duplicate-document.js";
import { findDocuments } from "./find-documents.js";
import { findVersions } from "./find-versions.js";
import { getDocument } from "./get-document.js";
import { listCapabilities } from "./list-capabilities.js";
import { patchDocument } from "./patch-document.js";
import { publishDocument } from "./publish-document.js";
import { runAction } from "./run-action.js";
import { validateDocument } from "./validate-document.js";

import type { McpxBuiltinTool } from "../define-tool.js";

/**
 * The builtin tools, in registration order. The set is fixed, so adding a
 * collection, block or field never changes it. They differ from custom tools
 * in `available`, which derives from the slugs the connection's scopes reach.
 */
export const BUILTIN_TOOLS: McpxBuiltinTool[] = [
	listCapabilities,
	describeSchema,
	findDocuments,
	getDocument,
	findVersions,
	patchDocument,
	createDocument,
	duplicateDocument,
	validateDocument,
	publishDocument,
	deleteDocument,
	runAction,
];
