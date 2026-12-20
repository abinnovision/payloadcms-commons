"use client";

import { useField } from "@payloadcms/ui";
import React from "react";

import { McpxScopePicker } from "./scope-picker.js";

import type { McpxScopeChoices } from "./scope-picker.js";

/**
 * The connection's `scopes` field: the consent page's picker over the stored
 * space-separated scopes. Saves them in the picker's order.
 */
export const McpxScopesField: React.FC<{
	path: string;
	readOnly?: boolean;
	choices: McpxScopeChoices;
}> = ({ path, readOnly, choices }) => {
	const { value, setValue, showError, errorMessage } = useField<string | null>({
		path,
	});
	const order = [
		"read",
		"write",
		"publish",
		"delete",
		"propose",
		...choices.apps.map(({ name }) => name),
	];

	return (
		<div className="field-type">
			<McpxScopePicker
				choices={choices}
				name={path}
				onChange={(next) => {
					setValue(order.filter((scope) => next.has(scope)).join(" "));
				}}
				readOnly={readOnly}
				value={new Set((value ?? "").split(" "))}
			/>
			{showError ? <p role="alert">{errorMessage}</p> : null}
		</div>
	);
};
