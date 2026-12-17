import {
	base,
	configFiles,
	nestjs,
	stylistic,
	vitest,
} from "@abinnovision/eslint-config-base";
import { defineConfig } from "eslint/config";

export default defineConfig([
	{ extends: [base, nestjs, vitest, stylistic] },
	{ files: ["*.{c,m,}{t,j}s"], extends: [configFiles] },
	{
		rules: {
			/*
			 * Symbols are exported inline on their declaration, so exports are
			 * interleaved with the private helpers they sit next to.
			 */
			"import/exports-last": "off",
		},
	},
	{
		files: ["src/admin/**/*.{ts,tsx}"],
		ignores: ["src/admin/**/*.spec.{ts,tsx}"],
		rules: {
			"@typescript-eslint/no-restricted-imports": [
				"error",
				{
					patterns: [
						{
							group: ["payload", "payload/*"],
							allowTypeImports: true,
							message:
								"./admin ships to the browser through the admin import map. Only `import type` may cross into it from payload.",
						},
						{
							group: [
								"node:*",
								"zod",
								"zod/*",
								"@modelcontextprotocol/sdk",
								"@modelcontextprotocol/sdk/*",
							],
							message:
								"./admin ships to the browser through the admin import map, so nothing server-side may reach it.",
						},
						{
							regex: "^\\.\\./",
							message: "./admin may not import from the rest of src/.",
						},
					],
				},
			],
		},
	},
]);
