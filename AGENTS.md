<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->

# payloadcms-commons

Issues for this repository live in the Linear team **abi software**.

## Toolchain

`.config/mise.toml` is the only toolchain version pin. Yarn's version comes from
`packageManager` in `package.json`. `mise run setup-dev` installs the dependencies and the
git hooks.

[hk](https://hk.jdx.dev/) runs the git hooks (`.config/hk.pkl`): formatters and linters on
pre-commit, conventional commit format on commit-msg. When a hook fails, fix the cause
instead of skipping it.

## Commands

```bash
yarn build      # Build all packages
yarn check      # Lint, format and type checks (read-only)
yarn fix        # Fix lint and format issues
yarn test-unit  # Run unit tests
```
