import { walkModuleGraph } from "@internal/test-utils/module-graph";
import { existsSync, readdirSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The layering, keyed by file or by directory (trailing slash). A file may
 * import its own layer and the ones below it. Several layers are single files
 * in src/, which is why this is a map rather than a list of directories.
 */
const LAYERS: Record<string, number> = {
	"types.ts": 0,
	"result.ts": 0,
	"error-code.ts": 0,
	"request.ts": 0,
	"version.ts": 0,
	"i18n.ts": 0,
	"guards.ts": 0,
	"strategy.ts": 0,
	"entity.ts": 0,
	"define-tool.ts": 0,
	"keys.ts": 0,
	"action.ts": 0,
	"scopes.ts": 0,
	"settings.ts": 0,
	"operations.ts": 0,
	"access.ts": 2,
	"options.ts": 1,
	"user-collection.ts": 1,
	"schema/": 1,
	"write/": 2,
	"actions/": 2,
	"connections/": 3,
	"oauth/": 3,
	"upload/": 2,
	"leases/": 2,
	"auth/": 3,
	"tools/": 3,
	"endpoint/": 4,
	"changes/": 4,
	"changes/protocol.ts": 0,
	"changes/index.ts": 5,
	"plugin.ts": 5,
	"index.ts": 5,
	"local.ts": 5,
	"upstream/": 5,
};

/**
 * `./admin` ships to the browser, so it stands outside the layering and may
 * reach nothing else in src/. The `no-restricted-imports` rule in
 * eslint.config.ts says the same.
 */
const ADMIN = "admin/";

const pathOf = (file: string): string => relative(here, file);

const layerOf = (file: string): number | undefined => {
	const path = pathOf(file);

	return LAYERS[path] ?? LAYERS[`${path.split("/")[0]!}/`];
};

const isAdmin = (file: string): boolean => pathOf(file).startsWith(ADMIN);

const sourceFiles = readdirSync(here, { recursive: true, encoding: "utf8" })
	.filter((name) => /\.tsx?$/.test(name) && !name.includes(".spec."))
	.map((name) => resolve(here, name));

/*
 * Type-only imports are followed, unlike in the module boundary specs. Those
 * are about what reaches a bundle, where a type erases; this is about design,
 * where naming a higher layer's type is a dependency in the forbidden
 * direction all the same.
 */
const walked = new Map<string, Set<string>>();

// One walk records the direct imports of every file it reaches.
const importsOf = (file: string): string[] => {
	if (!walked.has(file)) {
		for (const [source, targets] of walkModuleGraph(file, {
			includeTypeImports: true,
		}).imports) {
			walked.set(source, targets);
		}
	}

	return [...(walked.get(file) ?? [])];
};

const forbiddenImports = (file: string, layer: number): string[] =>
	importsOf(file)
		.filter((target) => isAdmin(target) || (layerOf(target) ?? 0) > layer)
		.map((target) => `${pathOf(file)} -> ${pathOf(target)}`);

const forbiddenAdminImports = (file: string): string[] =>
	importsOf(file)
		.filter((target) => !isAdmin(target))
		.map((target) => `${pathOf(file)} -> ${pathOf(target)}`);

describe("layer boundaries", () => {
	it("finds server and admin files to check", () => {
		expect(sourceFiles.filter((file) => !isAdmin(file))).not.toEqual([]);
		expect(sourceFiles.filter(isAdmin)).not.toEqual([]);
	});

	it("names only files and directories that exist", () => {
		expect(
			Object.keys(LAYERS).filter((path) => !existsSync(resolve(here, path))),
		).toEqual([]);
	});

	it("assigns every source file to a layer or to admin", () => {
		expect(
			sourceFiles
				.filter((file) => !isAdmin(file) && layerOf(file) === undefined)
				.map(pathOf),
		).toEqual([]);
	});

	it("imports only the same or lower layers", () => {
		expect(
			sourceFiles
				.filter((file) => !isAdmin(file))
				.flatMap((file) => forbiddenImports(file, layerOf(file)!)),
		).toEqual([]);
	});

	it("keeps admin to its allowed imports", () => {
		expect(
			sourceFiles
				.filter(isAdmin)
				.flatMap((file) => forbiddenAdminImports(file)),
		).toEqual([]);
	});

	/*
	 * Guards against the layer check passing because type-only edges are
	 * invisible: auth/resolve.ts reaches options.ts through `import type`
	 * alone, which must be flagged once the file is held to layer 0.
	 */
	it("sees a forbidden type-only edge", () => {
		const resolver = resolve(here, "auth", "resolve.ts");
		const valueImports = walkModuleGraph(resolver).imports.get(resolver);

		expect([...(valueImports ?? [])].map(pathOf)).not.toContain("options.ts");
		expect(forbiddenImports(resolver, 0)).toContain(
			"auth/resolve.ts -> options.ts",
		);
	});

	it("sees an import outside admin", () => {
		expect(forbiddenAdminImports(resolve(here, "local.ts"))).toContain(
			"local.ts -> plugin.ts",
		);
	});
});
