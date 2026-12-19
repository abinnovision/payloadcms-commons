import React from "react";

import { T } from "./tokens.js";

/**
 * What may be granted: `publish` and `delete` only where some exposed entity
 * allows them, `propose` only where change sets are on, plus the app scopes by
 * label.
 */
export interface McpxScopeChoices {
	publish: boolean;
	delete: boolean;
	propose: boolean;
	apps: { name: string; label: string }[];
}

const LEVELS = [
	{ scope: "read", label: "Read", hint: "Read content and the schema." },
	{
		scope: "write",
		label: "Edit drafts",
		hint: "Read, create and edit drafts. Collections without drafts change live.",
	},
	{ scope: "publish", label: "Publish", hint: "Edit drafts and publish them." },
] as const;

const LEVEL_SCOPES: readonly string[] = LEVELS.map(({ scope }) => scope);

const styles = {
	fieldset: {
		border: `1px solid ${T.border}`,
		borderRadius: T.radius,
		padding: `calc(${T.base} * 0.75)`,
		margin: `0 0 ${T.base}`,
	},
	option: {
		display: "flex",
		gap: `calc(${T.base} * 0.5)`,
		alignItems: "baseline",
		marginBottom: `calc(${T.base} * 0.5)`,
		color: T.text,
	},
	hint: { color: T.textTertiary },
	footer: { margin: 0, color: T.textSecondary },
} as const;

export interface McpxScopePickerProps {
	choices: McpxScopeChoices;
	/**
	 * The picked scopes. The highest level among them is the checked radio.
	 */
	value: ReadonlySet<string>;
	/**
	 * The name of every input. The consent form posts them as `scope`.
	 */
	name: string;
	/**
	 * Makes the inputs controlled. Without it they are plain form inputs.
	 */
	onChange?: (scopes: Set<string>) => void;
	readOnly?: boolean | undefined;
}

/**
 * The access level as radios and the extra scopes as checkboxes, with
 * `publish` and `delete` left out where `choices` has none.
 */
export const McpxScopePicker: React.FC<McpxScopePickerProps> = ({
	choices,
	value,
	name,
	onChange,
	readOnly,
}) => {
	const levels = LEVELS.filter(
		({ scope }) => scope !== "publish" || choices.publish,
	);
	const level = levels.findLast(({ scope }) => value.has(scope))?.scope;
	const extras = [
		...(choices.delete
			? [
					{
						scope: "delete",
						label: "Delete",
						hint: "Delete documents, or move them to trash.",
					},
				]
			: []),
		...(choices.propose
			? [
					{
						scope: "propose",
						label: "Propose changes",
						hint: "Propose edits for a person to review. Approved proposals can delete where a collection allows it.",
					},
				]
			: []),
		...choices.apps.map((app) => ({ scope: app.name, label: app.label })),
	];

	const option = (
		type: "radio" | "checkbox",
		{ scope, label, hint }: { scope: string; label: string; hint?: string },
		next: () => Set<string>,
	) => {
		const checked = type === "radio" ? scope === level : value.has(scope);

		return (
			<label key={scope} style={styles.option}>
				<input
					disabled={readOnly}
					name={name}
					type={type}
					value={scope}
					{...(onChange
						? {
								checked,
								onChange: () => {
									onChange(next());
								},
							}
						: { defaultChecked: checked })}
				/>
				<span>
					{label}
					{hint === undefined ? null : (
						<>
							{" "}
							<span style={styles.hint}>{hint}</span>
						</>
					)}
				</span>
			</label>
		);
	};

	return (
		<fieldset style={styles.fieldset}>
			<legend>Access</legend>
			{levels.map((entry) =>
				option("radio", entry, () =>
					new Set(
						[...value].filter((scope) => !LEVEL_SCOPES.includes(scope)),
					).add(entry.scope),
				),
			)}
			{extras.map((entry) =>
				option("checkbox", entry, () => {
					const next = new Set(value);

					if (!next.delete(entry.scope)) {
						next.add(entry.scope);
					}

					return next;
				}),
			)}
			<p style={styles.footer}>
				Clients act as you: these limits apply on top of what your account may
				do.
			</p>
		</fieldset>
	);
};
