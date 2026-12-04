"use client";

import { ChevronIcon, SpinnerIcon } from "@payloadcms/ui";
import { createContext, useId, useState } from "react";

import type { FlueApi } from "./api.js";
import type { ToolCallMessagePartComponent } from "@assistant-ui/react";

/** What the tool renderers need beyond their part. */
export interface ToolsContextValue {
	api: FlueApi;
	adminRoute: string;
	/** The admin's origin, which resolves a relative admin URL. */
	origin: string;
}

export const ToolsContext = createContext<ToolsContextValue | null>(null);

// An MCP result often arrives as JSON text, which reads better indented.
const parsed = (value: string): unknown => {
	try {
		return JSON.parse(value);
	} catch {
		return value;
	}
};

const format = (value: unknown): string => {
	const shown = typeof value === "string" ? parsed(value) : value;

	return typeof shown === "string" ? shown : JSON.stringify(shown, null, 2);
};

// The agent reaches Payload through one MCP server, so its prefix says nothing.
const shortName = (toolName: string): string =>
	toolName.replace(/^mcp__payload__/, "");

/**
 * One tool call: its name and status, expanding to input and output.
 */
export const ToolRow: ToolCallMessagePartComponent = ({
	toolName,
	args,
	result,
	isError,
	status,
}) => {
	const [expanded, setExpanded] = useState(false);
	const detailsId = useId();
	const state =
		result === undefined
			? status.type === "running"
				? "Running"
				: "No result"
			: isError === true
				? "Failed"
				: "Done";

	return (
		<div className="flue-tool" data-state={state.toLowerCase()}>
			<button
				aria-controls={detailsId}
				aria-expanded={expanded}
				className="flue-disclosure flue-tool__header"
				onClick={() => {
					setExpanded((current) => !current);
				}}
				title={toolName}
				type="button"
			>
				<span aria-hidden="true" className="flue-disclosure__chevron">
					<ChevronIcon direction="right" size={16} />
				</span>
				<span className="flue-disclosure__label flue-tool__name">
					{shortName(toolName)}
				</span>
				<span className="flue-tool__status">
					{state === "Running" ? <SpinnerIcon size="sm" /> : null}
					{state}
				</span>
			</button>
			{expanded ? (
				<div className="flue-tool__details" id={detailsId}>
					<p className="flue-tool__label">Input</p>
					<pre className="flue-tool__code">{format(args)}</pre>
					{result === undefined ? null : (
						<>
							<p className="flue-tool__label">
								{isError === true ? "Error" : "Output"}
							</p>
							<pre className="flue-tool__code">{format(result)}</pre>
						</>
					)}
				</div>
			) : null}
		</div>
	);
};
