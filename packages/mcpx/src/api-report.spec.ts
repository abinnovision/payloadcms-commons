import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

const ENTRIES: Record<string, string> = {
	index: "index.ts",
	admin: "admin/index.ts",
	changes: "changes/index.ts",
	local: "local.ts",
	upstream: "upstream/index.ts",
};

const program = (): ts.Program => {
	const configPath = resolve(here, "../tsconfig.json");
	const { config } = ts.readConfigFile(configPath, (path) =>
		ts.sys.readFile(path),
	) as { config: unknown };
	const { options } = ts.parseJsonConfigFileContent(
		config,
		ts.sys,
		dirname(configPath),
	);

	return ts.createProgram(
		Object.values(ENTRIES).map((entry) => resolve(here, entry)),
		options,
	);
};

const isLocal = (node: ts.Node): boolean => {
	const file = node.getSourceFile();

	return !file.isDeclarationFile && file.fileName.startsWith(here + sep);
};

const resolved = (checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol =>
	symbol.flags & ts.SymbolFlags.Alias
		? checker.getAliasedSymbol(symbol)
		: symbol;

const KINDS: [ts.SymbolFlags, string][] = [
	[ts.SymbolFlags.Interface, "interface"],
	[ts.SymbolFlags.TypeAlias, "type"],
	[ts.SymbolFlags.Class, "class"],
	[ts.SymbolFlags.Function, "function"],
];

const kindOf = (symbol: ts.Symbol): string =>
	KINDS.find(([flag]) => symbol.flags & flag)?.[1] ?? "const";

// Interfaces and aliases by their text, values by their type.
const textOf = (checker: ts.TypeChecker, symbol: ts.Symbol): string => {
	const declaration = symbol.declarations![0]!;

	return symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias)
		? (symbol.declarations ?? []).map((node) => node.getText()).join("\n")
		: checker.typeToString(
				checker.getTypeOfSymbolAtLocation(symbol, declaration),
				declaration,
				ts.TypeFormatFlags.NoTruncation,
			);
};

/*
 * The package-local symbols a declaration's signature names: property,
 * parameter, return and heritage types. Function bodies and call arguments
 * are implementation, so they are skipped.
 */
const referencesOf = (
	checker: ts.TypeChecker,
	declaration: ts.Node,
): ts.Symbol[] => {
	const found: ts.Symbol[] = [];
	const visit = (node: ts.Node): void => {
		if (ts.isBlock(node)) {
			return;
		}

		if (ts.isCallExpression(node)) {
			node.typeArguments?.forEach(visit);

			return;
		}

		if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
			node.typeParameters?.forEach(visit);
			for (const parameter of node.parameters) {
				if (parameter.type) {
					visit(parameter.type);
				}
			}

			if (node.type) {
				visit(node.type);
			}

			return;
		}

		const name = ts.isTypeReferenceNode(node)
			? node.typeName
			: ts.isExpressionWithTypeArguments(node) || ts.isTypeQueryNode(node)
				? ts.isTypeQueryNode(node)
					? node.exprName
					: node.expression
				: undefined;
		const symbol = name && checker.getSymbolAtLocation(name);
		const target = symbol && resolved(checker, symbol);

		if (
			target &&
			!(target.flags & ts.SymbolFlags.TypeParameter) &&
			target.declarations?.some(isLocal)
		) {
			found.push(target);
		}

		ts.forEachChild(node, visit);
	};

	visit(declaration);

	return found;
};

describe("the API report", () => {
	it(
		"matches the snapshot of every entrypoint",
		{ timeout: 60_000 },
		async () => {
			const built = program();
			const checker = built.getTypeChecker();
			const exportsOf = Object.fromEntries(
				Object.entries(ENTRIES).map(([name, entry]) => {
					const file = built.getSourceFile(resolve(here, entry))!;

					return [
						name,
						checker
							.getExportsOfModule(checker.getSymbolAtLocation(file)!)
							.map((symbol) => ({
								name: symbol.name,
								symbol: resolved(checker, symbol),
							}))
							.sort((a, b) => a.name.localeCompare(b.name)),
					];
				}),
			);
			const exported = new Set(
				Object.values(exportsOf).flatMap((list) =>
					list.map(({ symbol }) => symbol),
				),
			);

			for (const [name, list] of Object.entries(exportsOf)) {
				const own = new Set(list.map(({ symbol }) => symbol));
				const reachable = new Set<ts.Symbol>();
				const queue = list.map(({ symbol }) => symbol);

				while (queue.length > 0) {
					for (const declaration of queue.shift()!.declarations ?? []) {
						for (const target of referencesOf(checker, declaration)) {
							if (!own.has(target) && !reachable.has(target)) {
								reachable.add(target);
								queue.push(target);
							}
						}
					}
				}

				const sorted = [...reachable].sort((a, b) =>
					a.name.localeCompare(b.name),
				);
				const report = [
					"# Exports",
					...list.map(
						({ name: exportName, symbol }) =>
							`\n## ${exportName} (${kindOf(symbol)})\n${textOf(checker, symbol)}`,
					),
					"\n# Reachable declarations",
					...sorted.map(
						(symbol) =>
							`\n## ${symbol.name} (${kindOf(symbol)})\n${textOf(checker, symbol)}`,
					),
					"\n# Referenced but not exported",
					...sorted
						.filter((symbol) => !exported.has(symbol))
						.map((symbol) => `- ${symbol.name}`),
					"",
				].join("\n");

				// eslint-disable-next-line no-await-in-loop
				await expect(report).toMatchFileSnapshot(`../api/${name}.api.txt`);
			}
		},
	);
});
