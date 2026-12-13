---
title: Install Anvil
description: Build Anvil from source, verify the CLI, and run one offline compiler smoke test.
sidebar:
  order: 1
---

Build Anvil from source. The payments example builds the CLI and its
dependencies, then checks the generated tools against a local mock.

## Requirements

- Node.js 22.23.4 or later
- Corepack
- Git

The full source build includes Astro. Its Node requirement is separate from
the requirements of packages that have already been built:

| Use | Minimum Node.js |
| --- | --- |
| Install and build this workspace, including the docs site | 22.23.4 |
| Run the built CLI or use `@anvil/compiler` | 22.19.0 |
| Use `@anvil/fuzz` independently | 22.17.0 |

The compiler floor avoids a Node 22.17 `fs.glob` failure when importing a
directory containing symlinks. The CLI inherits that compiler requirement.
CI tests each package at the minimum declared in its own `engines.node`.

```bash
node --version
corepack --version
git --version
```

You do not need Docker, a database, cloud credentials, or an upstream API.

## Clone and build

```bash
git clone https://github.com/vamsiramakrishnan/anvil.git
cd anvil
corepack pnpm install --frozen-lockfile
corepack pnpm try:payments
```

Corepack selects pnpm 10.33.0 from `package.json`. The example should show
one callable lookup and two blocked refund attempts. It prints the generated
directory so you can inspect the skill and SDK manifest. To build the whole
workspace, including the docs site, run `corepack pnpm build`.

Check the installed CLI from the repository root.

```bash
corepack pnpm anvil --version
corepack pnpm anvil --help
```

`pnpm anvil` runs `packages/cli/dist/bin-anvil.js` from the current checkout.

The version is the same at every commit. To key a cache on the build that
produced an artifact, read the build identity instead:

```bash
corepack pnpm anvil --version --json
```

It prints the version, the commit the CLI was built at (`null` outside a git
checkout), and `digest`, a SHA-256 over the built files of the CLI and every
`@anvil/*` package it loads, with each package's own digest under
`packages`. The digest changes when any of that code changes and stays the
same for an identical build at another commit.
Elsewhere in these guides, `pnpm` is shorthand for `corepack pnpm` and
`anvil` assumes you have set up an alias or executable.

## Repeat the example in a temporary directory

The documentation tests run this block with the built CLI. It leaves your
existing generated bundles alone.

```bash
# [docs-tested]
(
  set -e
  WORK=$(mktemp -d)
  trap 'rm -rf "$WORK"' EXIT
  node examples/payments/try.mjs "$WORK"
  for bundle in "$WORK"/payments-*/full; do
    node packages/cli/dist/bin-anvil.js status "$bundle" --root "$(dirname "$bundle")"
    node packages/cli/dist/bin-anvil.js inspect "$bundle" >/dev/null
    test -f "$bundle/air.yaml"
    test -f "$bundle/mcp/server.js"
    test -f "$bundle/skill/SKILL.md"
  done
)
```

The example checks the CLI catalog, SDK manifest, skill and MCP behavior for
lookup, then checks refund refusals and a dry run in a separate bundle. These
local checks cannot establish access to a live API.

## Optional shell alias

```bash
alias anvil='node packages/cli/dist/bin-anvil.js'
anvil --help
```

The alias applies only to the current shell unless you add it to a shell
profile. Use it only when the checkout path is stable.

## Installation failures

| Symptom | Action |
| --- | --- |
| `pnpm: command not found` | Run `corepack enable`, then reopen the shell if required |
| pnpm version mismatch | Run `corepack pnpm --version` and compare it with `packageManager` in `package.json` |
| Missing module under `dist/` | Run `pnpm build` and fix the first package failure |
| `sharp` or `esbuild` install failure | Confirm the Node version, remove `node_modules`, and reinstall with the pinned pnpm version |
| Docs fail after packages build | Run `pnpm --filter @anvil/docs build` to isolate the Astro failure |

For compiler and bundle failures, use
[troubleshooting](/anvil/guides/troubleshooting/).

## Next

[Run the quickstart](/anvil/start/quickstart/) to inspect a mutation, observe a
policy refusal, and verify the generated MCP path.
