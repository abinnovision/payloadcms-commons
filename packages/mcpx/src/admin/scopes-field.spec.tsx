import { describe, expect, it, vi } from "vitest";

import type { McpxScopePickerProps } from "./scope-picker.js";
import type { ReactElement } from "react";

const setValue = vi.fn();

vi.mock("@payloadcms/ui", () => ({
	useField: () => ({ value: "read", setValue, showError: false }),
}));

const { McpxScopesField } = await import("./scopes-field.js");

// The picker element the field renders, read without mounting it.
const picker = (
	choices: McpxScopePickerProps["choices"],
): McpxScopePickerProps => {
	const field = McpxScopesField({ path: "scopes", choices }) as ReactElement<{
		children: ReactElement<McpxScopePickerProps>[];
	}>;

	return field.props.children[0]!.props;
};

describe("mcpxScopesField", () => {
	it("saves every picked scope in canonical order, propose included", () => {
		const { onChange } = picker({
			publish: true,
			delete: true,
			propose: true,
			apps: [{ name: "reports", label: "Reports" }],
		});

		onChange?.(new Set(["reports", "propose", "delete", "write", "read"]));

		expect(setValue).toHaveBeenLastCalledWith(
			"read write delete propose reports",
		);
	});
});
