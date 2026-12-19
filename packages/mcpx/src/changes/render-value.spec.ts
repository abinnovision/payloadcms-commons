import { describe, expect, it } from "vitest";

import { plainText } from "./render-value.js";

const paragraph = (...texts: string[]) => ({
	type: "paragraph",
	children: texts.map((text) => ({ type: "text", text })),
});

describe("plainText", () => {
	it("joins text nodes, one block-level node per line", () => {
		expect(
			plainText({
				root: {
					type: "root",
					children: [
						paragraph("We ship ", "on Tuesday."),
						paragraph("Next steps"),
					],
				},
			}),
		).toBe("We ship on Tuesday.\nNext steps");
	});

	it("reads anything else as empty", () => {
		expect(plainText(null)).toBe("");
	});

	it("caps long text", () => {
		expect(
			plainText({ root: { children: [paragraph("x".repeat(3000))] } }),
		).toHaveLength(2001);
	});
});
