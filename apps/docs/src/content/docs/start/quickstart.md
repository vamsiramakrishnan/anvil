---
title: Quickstart
description: Give a support agent one payment lookup tool. Test it against a mock and see which checks block a refund in a separate bundle.
sidebar:
  order: 2
---

“Did this payment go through?” Give support one lookup tool to answer that
question. Then test the refund rules for billing. Both use the same API.

## Run the example

Use Git, Node.js 22.23.4+ and Corepack. If you already followed
[Install Anvil](/anvil/cookbooks/install-anvil/), skip to the results.

```bash
git clone https://github.com/vamsiramakrishnan/anvil.git
cd anvil
corepack pnpm install --frozen-lockfile
corepack pnpm try:payments
```

The last command builds the CLI and creates two bundles in a new directory
under `generated/`. All API traffic goes to a local mock. No credentials are
needed. Look for these results in the output.

```text
1 of 4 operations available. Only payment lookup is callable.
MCP lookup against the local mock passed 4 checks, skipped 1.
Refund blocked twice (confirmation_required, idempotency_required).
With confirmation and a key, Anvil planned POST /payments/pay_123/refunds. No refund sent.
```

In the printed `lookup` directory, open `skill/SKILL.md` for the agent's
instructions and `sdk/manifest.json` for the generated methods. The report
`selftest.report.json` shows which tools the MCP server exposed, a successful
round trip, how a 404 maps to an error, and a retry after a 503. It skips the
mutation check because this bundle has no writes.

## 1. Reproduce the lookup

The [lookup profile](https://github.com/vamsiramakrishnan/anvil/blob/main/examples/payments/lookup.profile.yaml)
selects `getPayment` and pins the parsed content of the sample OpenAPI
document. A change to the contract requires a fresh review. From the repository
root, compile to a stable path and preview a request.

```bash
corepack pnpm anvil compile examples/payments/openapi.yaml \
  --profile examples/payments/lookup.profile.yaml \
  --service payments --out generated/lookup
corepack pnpm anvil run generated/lookup catalog --json
corepack pnpm anvil run generated/lookup payments get \
  --payment-id pay_123 --mcp direct --dry-run
```

The catalog contains only `payments.payments.get`. The preview shows
`GET /payments/pay_123`. No upstream request is sent.

The examples use approvals without
[operation digests](/anvil/reference/adr/0032-operation-approval-digest/).
The `approval/legacy_missing_digest` warning in `air.yaml` means the example
pins the source but leaves the compiled operation unbound. For your own API,
review the generated operation and bind approval to its digest before release.

If you also have the AIPlex CLI, preview which tools qualify for its MCP gateway.

```bash
aiplex mcp anvil payments --manifest generated/lookup/sdk/manifest.json
```

Expect one eligible read, `payments_get_payment`. This offline preview grants
no access. [AIPlex setup](https://github.com/vamsiramakrishnan/aiplex/blob/v1.2.1/docs/anvil-mcp.md)
covers the separate HTTPS endpoint, credentials, caller permissions and quotas.

## 2. Inspect a separate refund bundle

The full example manifest approves all four operations. Keep this bundle
separate from the support agent's lookup bundle.

```bash
export ANVIL_BUNDLE=generated/quickstart-payments
corepack pnpm anvil compile examples/payments/openapi.yaml \
  --manifest examples/payments/anvil.yaml \
  --service payments --out "$ANVIL_BUNDLE"
corepack pnpm anvil status "$ANVIL_BUNDLE"
corepack pnpm anvil inspect "$ANVIL_BUNDLE"
```

`status` shows the next step and any missing evidence. In the inspection,
find `payments.refunds.create`. The example marks this call as irreversible
and requires both confirmation and a caller-supplied idempotency key.

## 3. Observe the refusal

Try to preview a refund without those inputs.

```bash
corepack pnpm anvil run "$ANVIL_BUNDLE" refunds create \
  --payment-id pay_123 \
  --amount 4200 \
  --currency usd \
  --reason duplicate_charge \
  --mcp direct --dry-run --json
```

The CLI exits with code 3. The error includes these fields.

```json
{
  "error": {
    "code": "confirmation_required",
    "retryable": false,
    "safe_to_retry": false,
    "required_flags": ["--confirm", "--idempotency-key"]
  }
}
```

Try again with only `--confirm` added. The next refusal is
`idempotency_required`. The CLI checks policy even on a dry run.

## 4. Preview the request

Supply both required inputs.

```bash
corepack pnpm anvil run "$ANVIL_BUNDLE" refunds create \
  --payment-id pay_123 \
  --amount 4200 \
  --currency usd \
  --reason duplicate_charge \
  --idempotency-key refund-pay_123-001 \
  --confirm \
  --mcp direct --dry-run --json
```

The plan shows `POST /payments/pay_123/refunds` and `idempotencyKeyPresent: true`.
Anvil sends no refund. Before enabling retries on a real write, verify that the
upstream service honors the key and understand how long it retains it.

## 5. Verify the generated MCP path

```bash
corepack pnpm anvil certify "$ANVIL_BUNDLE"
corepack pnpm anvil selftest "$ANVIL_BUNDLE"
corepack pnpm anvil status "$ANVIL_BUNDLE"
```

`certify` checks that generated artifacts agree with AIR. `selftest` starts the
generated mock and MCP servers, calls the approved tools over local transport,
and checks refusal behavior.

Both records identify the current bundle hash. Change the bundle and the
records become stale.

For the complete release gate, also run `conformance` and `simulate`. See
[Operating Anvil](/anvil/guides/operating-anvil/).

## What you created

| Path | Contains |
| --- | --- |
| `air.yaml` | Canonical operation and safety model |
| `cli/` | Typed commands for approved operations |
| `mcp/` | Generated MCP server |
| `sdk/` | TypeScript, Python, Go, and Java clients |
| `skill/` | Agent setup and operation reference |
| `plugin/` | Hooks for supported coding harnesses |
| `mock/`, `tests/`, `skill/evals/` | Mock, conformance, and agent-evaluation assets |
| `deploy/` | Runtime and infrastructure inputs |

Do not patch these files. Change the source contract or manifest and recompile.

## 6. Compile your contract

Replace `path/to/spec` with your contract.

```bash
corepack pnpm anvil agentify path/to/spec \
  --service inventory \
  --out generated/inventory

corepack pnpm anvil status generated/inventory
corepack pnpm anvil inspect generated/inventory
corepack pnpm anvil assess generated/inventory
corepack pnpm anvil lint generated/inventory
```

`agentify` captures, compiles, assesses, and proposes capability groups. It
then stops. It does not infer approval, certify, publish, or deploy. Explicit
approvals in a reviewed manifest are preserved.

If a required fact is missing, add it to a reviewed
[Anvil manifest](/anvil/guides/manifest/) and recompile.

## Clean up

Remove only the directories created during this tutorial under `generated/`.
The source snapshot stays under `.anvil/sources` for reuse. Run
`unset ANVIL_BUNDLE` to clear the shell variable.

## Continue by task

- Non-OpenAPI input: [source format support](/anvil/guides/source-formats/)
- Unresolved mutations: [enrich and approve](/anvil/guides/enrich-approve-workflow/)
- CI integration: [run Anvil in CI](/anvil/guides/ci/)
- Gateway export: [import a gateway estate](/anvil/cookbooks/import-a-gateway-estate/)
- Failure or refusal: [troubleshooting](/anvil/guides/troubleshooting/)
