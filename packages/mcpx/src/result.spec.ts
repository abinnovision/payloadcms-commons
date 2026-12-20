import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { errorResult, jsonResult, toolError } from "./result.js";

const here = dirname(fileURLToPath(import.meta.url));

describe("jsonResult and errorResult", () => {
	it("serializes a value as JSON text", () => {
		const result = jsonResult({ a: 1 });

		expect(result.isError).toBeUndefined();
		expect(result.content).toEqual([{ type: "text", text: '{"a":1}' }]);
	});

	it("marks an error result and carries extras", () => {
		const result = errorResult("nope", { problems: ["x"] });

		expect(result.isError).toBe(true);
		expect(result.content).toEqual([
			{ type: "text", text: '{"error":"nope","problems":["x"]}' },
		]);
	});

	it("puts the code of a builtin error after the message", () => {
		expect(toolError("stale", "nope", { updatedAt: "x" }).content).toEqual([
			{
				type: "text",
				text: '{"error":"nope","code":"stale","updatedAt":"x"}',
			},
		]);
	});

	// Builtin results go through `toolError`, so each names a code.
	it("is called only in result.ts", () => {
		const callers = readdirSync(here, { recursive: true, encoding: "utf8" })
			.filter((name) => /\.tsx?$/.test(name) && !name.includes(".spec."))
			.filter((name) =>
				readFileSync(resolve(here, name), "utf8").includes("errorResult("),
			);

		expect(callers).toEqual(["result.ts"]);
	});
});
