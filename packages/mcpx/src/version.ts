import { createRequire } from "node:module";

// Read at runtime: CI sets the released version in package.json after the build.
const { version } = createRequire(import.meta.url)("../package.json") as {
	version: string;
};

export const MCPX_VERSION = version;

export const MCPX_REPOSITORY_URL =
	"https://github.com/abinnovision/payloadcms-commons/tree/main/packages/mcpx";

export const MCPX_ISSUES_URL =
	"https://github.com/abinnovision/payloadcms-commons/issues";
