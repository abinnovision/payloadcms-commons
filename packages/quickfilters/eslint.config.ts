import {
	base,
	configFiles,
	nestjs,
	stylistic,
	vitest,
} from "@abinnovision/eslint-config-base";
import { defineConfig } from "eslint/config";

/** The bar is built from Payload's UI primitives, so nothing here needs Next. */
const noNext = {
	group: ["next", "next/*"],
	message:
		"quickfilters takes no dependency on Next. Use Payload's own components and hooks.",
};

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
			"@typescript-eslint/no-restricted-imports": [
				"error",
				{ patterns: [noNext] },
			],
		},
	},
	{
		files: ["src/*.ts"],
		rules: {
			"@typescript-eslint/no-restricted-imports": [
				"error",
				{
					patterns: [
						noNext,
						{
							group: ["react", "react/*", "@payloadcms/ui", "@payloadcms/ui/*"],
							allowTypeImports: true,
							message:
								"The `.` surface is loaded with the Payload config by the CLI, migrations and `generate:types`. Only `import type` may cross into it.",
						},
					],
				},
			],
		},
	},
]);
