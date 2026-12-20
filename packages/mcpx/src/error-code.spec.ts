import { APIError, Forbidden, NotFound, ValidationError } from "payload";
import { describe, expect, it } from "vitest";

import { codeOf, codeOfStatus, reasonOfCode } from "./error-code.js";

describe("codeOfStatus", () => {
	it.each([
		[401, "forbidden"],
		[403, "forbidden"],
		[404, "notFound"],
		[409, "conflict"],
		[423, "conflict"],
		[503, "unavailable"],
		[504, "unavailable"],
		[422, "invalid"],
		[500, "internal"],
	])("maps %i to %s", (status, code) => {
		expect(codeOfStatus(status)).toBe(code);
	});
});

describe("codeOf", () => {
	it("maps Payload's public errors by status", () => {
		const validation = new ValidationError({
			collection: "pages",
			errors: [{ path: "title", message: "Required" }],
		});

		expect(codeOf(validation)).toBe("invalid");
		expect(codeOf(new Forbidden())).toBe("forbidden");
		expect(codeOf(new NotFound())).toBe("notFound");
	});

	it("hides anything else as internal", () => {
		expect(codeOf(new APIError("secret", 409, null, false))).toBe("internal");
		expect(codeOf(new Error("driver exploded"))).toBe("internal");
	});
});

describe("reasonOfCode", () => {
	it.each([
		["forbidden", "forbidden"],
		["notFound", "forbidden"],
		["stale", "stale"],
		["internal", "internal"],
		["noTransactions", "noTransactions"],
		["transactionLost", "transactionLost"],
		["invalid", "invalid"],
		["conflict", "invalid"],
		["unavailable", "invalid"],
		[undefined, "invalid"],
		["teapot", "invalid"],
	])("maps %s to %s", (code, reason) => {
		expect(reasonOfCode(code)).toBe(reason);
	});
});
