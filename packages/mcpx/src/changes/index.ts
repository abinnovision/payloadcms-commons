import { applyWith } from "./apply.js";
import { describeWith } from "./describe.js";
import { proposeWith } from "./propose.js";
import { parseAllow, relationId } from "../auth/resolve.js";
import { optionsOf } from "../plugin.js";
import { knownScopes, parseScopes } from "../scopes.js";

import type { McpxChangeDescription } from "./describe.js";
import type {
	McpxApplyResult,
	McpxChangeSet,
	McpxChangeSetInput,
	McpxProposeResult,
} from "./protocol.js";
import type { NormalizedOptions } from "../options.js";
import type { McpxScope } from "../scopes.js";
import type { McpxAllow, McpxUser } from "../types.js";
import type { Payload } from "payload";

export { CHANGE_SET_SCHEMA } from "./protocol.js";

export type {
	McpxChangeDescription,
	McpxDescribedDocument,
	McpxDisplayValue,
	McpxFieldChange,
	McpxOperationDescription,
} from "./describe.js";
export type {
	McpxAgentText,
	McpxAppliedOperation,
	McpxApplyResult,
	McpxChangeFailureReason,
	McpxChangeOperation,
	McpxChangeOrigin,
	McpxChangePhase,
	McpxChangeProblem,
	McpxChangeRef,
	McpxChangeSet,
	McpxChangeSetInput,
	McpxChangeTool,
	McpxOnPropose,
	McpxProposeResult,
} from "./protocol.js";

// The caller vouches for `user`; it must be an admin user with an id.
const checkedOptions = (
	payload: Payload,
	user: McpxUser,
	caller: string,
): NormalizedOptions => {
	const options = optionsOf(payload);

	if (!options.changes) {
		throw new Error(
			`[payloadcms-mcpx] ${caller} needs the changes option of the plugin.`,
		);
	}

	if (
		relationId(user) === undefined ||
		user.collection !== options.userCollection
	) {
		throw new Error(
			`[payloadcms-mcpx] ${caller} needs a user of the "${options.userCollection}" collection with an id.`,
		);
	}

	return options;
};

/**
 * Validates a change set as `user` with `scopes`, writing nothing and calling
 * no sink. A valid result carries the set to store and review.
 */
export const proposeChangeSet = async (
	payload: Payload,
	args: {
		user: McpxUser;
		scopes: readonly McpxScope[];
		allow?: McpxAllow;
		context?: Readonly<Record<string, string>>;
		input: McpxChangeSetInput;
	},
): Promise<McpxProposeResult> => {
	const options = checkedOptions(payload, args.user, "proposeChangeSet");
	const allow = args.allow && parseAllow(args.allow, options);

	if (allow === null) {
		throw new Error(
			"[payloadcms-mcpx] proposeChangeSet got an allow that lists a slug this server does not expose.",
		);
	}

	return await proposeWith(payload, options, {
		user: args.user,
		scopes: parseScopes(args.scopes, knownScopes(options)).scopes,
		allow,
		context: args.context,
		input: args.input,
	});
};

/**
 * Describes a stored change set to `user`, the reviewer: schema-derived facts
 * read as the reviewer, with the agent's text kept apart.
 */
export const describeChangeSet = async (
	payload: Payload,
	args: { changeSet: McpxChangeSet; user: McpxUser },
): Promise<McpxChangeDescription> =>
	await describeWith(
		payload,
		checkedOptions(payload, args.user, "describeChangeSet"),
		args,
	);

/**
 * Applies a stored change set as `user`, the approver, once per `id`. A
 * second call with the same id returns `alreadyClaimed` and runs nothing.
 */
export const applyChangeSet = async (
	payload: Payload,
	args: { id: string; changeSet: McpxChangeSet; user: McpxUser },
): Promise<McpxApplyResult> =>
	await applyWith(
		payload,
		checkedOptions(payload, args.user, "applyChangeSet"),
		args,
	);
