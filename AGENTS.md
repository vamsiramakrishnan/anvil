# Working on Anvil

Anvil is an agent toolchain compiler: it turns API specifications into aligned
CLI + MCP + skill + client-SDK artifacts from one model (AIR). This file is the
runtime-native entry point for coding agents operating this repository.

## Operate Anvil through its own skill
The canonical operating manual is a progressive-disclosure skill:
**`skills/anvil/SKILL.md`** (with `reference/` and `evals/`). Read it before
driving Anvil. It is generated from the command registry. Regenerate it with
`anvil skill skills/anvil` after command changes, and check the generated diff.

## Inspect a local bundle
1. `pnpm build` then `node packages/cli/dist/bin-anvil.js --help`.
2. `anvil compile <spec> --manifest <manifest> --out <dir>`.
3. `anvil inspect <dir>` and `anvil lint <dir>` — read the safety posture.
4. `anvil distill <dir>` — identify the minimal capability basis; `--as-enrich-plan` targets
   the residue. Enrich unsafe/uncertain operations via a manifest, or drive it
   with `anvil enrich --plan` (see `skills/anvil/reference/workflow.md`).
5. `anvil approve <dir> <operation-id...>` — only after inspecting risk.
6. Package the reviewed bundle with `anvil package skill <dir>`. Deployment is
 a separate operation: follow the target guide and the user's authorization.

## Rules
- Only approved operations are ever exposed. Never approve what you have not inspected.
- Do not assert idempotency you cannot prove. Leave unproven mutations `review_required`.
- Prefer `anvil run ... --dry-run` before real invocations. `anvil run --mcp stdio`
  routes the CLI through the bundle's own MCP server (skill → CLI → MCP).
- Fix a `weak_operation_name` with the manifest `name: { resource, verb }` axis —
  it re-projects the CLI command, MCP tool, and canonical name together (ADR-0024).

## Repo layout
- `packages/air` — AIR (the IR). `packages/compiler` — parse/normalize/classify/validate.
- `packages/runtime` — the safety runtime (errors, retry, idempotency, executor).
- `packages/mcp-runtime` — the thin MCP serving path (the deployed unit).
- `packages/generators` — CLI/MCP/skill/docs/deploy/mocks/evals/conformance.
- `packages/cli` — the `anvil` command + the shared tool-CLI engine.
- `examples/payments` — the reference spec + manifest.

Install with `pnpm install`; it also installs the pre-push hook
(`.githooks/pre-push`), which lints the changed files, runs `pnpm lint:prose`
when Markdown or docs files change, and typechecks the packages they touch
before every push. Run `pnpm build`, `pnpm typecheck`, and `pnpm test`
for implementation changes. For documentation changes, run `pnpm docs:check`,
`pnpm lint:prose` (ratcheted against `docs/architecture/prose-lint-baseline.json`;
run `pnpm lint:prose -- --update` after removing findings to bank lower counts,
as `--update` never raises counts), and the production site build. Do not log or
echo credentials.
