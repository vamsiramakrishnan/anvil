# Anvil

**Make legacy APIs agent-ready.**

Build an agent-computer interface for the APIs you already run. Start with
OpenAPI, SOAP/WSDL or OData. Give an agent one lookup tool or combine
approved calls across systems into a single business action.

For example, support can look up a payment. A returns agent can call
[`complete_return`](#define-business-actions) once to check the order, issue
the refund and open a support case.

You decide which writes need confirmation and when a retry is safe.
Anvil generates a CLI, an MCP server, a skill and typed SDKs.

[Try it locally](#try-it-locally) · [Bring your own API](#bring-your-own-api) ·
[Business actions](#define-business-actions) ·
[Documentation](https://vamsiramakrishnan.github.io/anvil/)

## Try it locally

You need Git, Node.js 22.23.4+ and Corepack. The example runs locally without
API credentials, Docker or a payment service.

```bash
git clone https://github.com/vamsiramakrishnan/anvil.git
cd anvil
corepack pnpm install --frozen-lockfile
corepack pnpm try:payments
```

The [example](examples/payments/try.mjs) builds two sets of tools, called
**bundles**, from [one OpenAPI file](examples/payments/openapi.yaml).

| Bundle | What you can verify |
| --- | --- |
| [Support lookup](examples/payments/lookup.profile.yaml) | Only 1 of 4 calls appears in the CLI catalog and SDK manifest. The MCP server exposes `payments_get_payment` and handles a mock 404 and a transient 503. |
| [Billing](examples/payments/anvil.yaml) | A refund dry run fails with `confirmation_required`, then `idempotency_required`. Supplying both inputs previews `POST /payments/pay_123/refunds`. No refund is sent. |

Open the printed `lookup/skill/SKILL.md` to see the instructions an agent gets.
Compare `lookup/sdk/manifest.json` with `lookup/selftest.report.json` to see
which calls were generated and tested. The mutation check is skipped in the
lookup bundle because it contains no writes.

[Run each command yourself](https://vamsiramakrishnan.github.io/anvil/start/quickstart/)
or open `corepack pnpm anvil console . --open` and select the generated bundle.
The [console](docs/console.md) shows how each operation was classified.

![Anvil review of the refund operation and its confirmation and idempotency rules](docs/assets/console/review.png)

## Bring your own API

Start with [OpenAPI, WSDL, GraphQL, proto3 or OData](docs/SOURCE_FORMATS.md).
Replace `path/to/spec` with your local contract. Commands below use `pnpm` as
shorthand for `corepack pnpm`, which selects the pinned version (10.33.0).

```bash
pnpm anvil agentify path/to/spec --service inventory --out generated/inventory
pnpm anvil status generated/inventory
pnpm anvil inspect generated/inventory
```

`agentify` proposes groups of operations and stops for review. Decide what the
agent needs, verify write and retry behavior with the API owner, then
[approve the selected calls](skills/anvil/reference/workflow.md). The sample
approvals apply only to the example. A narrow tool list still needs scoped
credentials and upstream authorization.

## Define business actions

The [returns example](examples/business/definition.json) asks the agent
for an order reference and refund amount. Anvil’s gateway checks the order,
passes the payment ID to billing and opens a case with support.
The agent gets refund and case references. Backend credentials stay
with the gateway.

If the refund succeeds but the case status is uncertain, Anvil reports the
completed refund and asks for reconciliation. Use the trace ID to check the
case before attempting another write.

| Layer | Responsibility |
| --- | --- |
| Business contract | Inputs, results, intent, source authority, effects, and recovery instructions |
| Shared runtime | Trusted caller context, policy checks, deterministic steps, and execution records |
| MCP, CLI, SDKs | Invoke the same business actions through a shared gateway |
| Skill | Explain when to call an action, what to ask, and when to escalate |

Skills guide judgment. The runtime executes the declared integration steps.
Approval of a public action does not establish that a backend is authoritative;
reviewers must verify those bindings and their effects.

Open **Business actions** in the console and import
[`examples/business/project.json`](examples/business/project.json). It contains
three synthetic calibration journeys: complete a return, amend an order, and
grant account access. Review an action, choose **Validate & preview**, save a
revision, then build its bundle. API import and business-project import accept
different inputs.

A **project** keeps the business definition, reviewed source snapshots, and
evaluation tasks together. The workbench shows what the agent sees alongside
what the runtime executes. It detects stale edits and reports which actions and
evaluations a source change affects.

The evaluation runner compares raw API tools, business tools, and business
tools with skill guidance. It requires an operator-configured agent adapter and
isolated fixtures. Scripted tests verify the runner; live-model effectiveness
requires measured trials. Optional execution journals retain attempted effects
and reconciliation evidence. Reconciliation records findings without replaying
writes.

[Author and run business actions](docs/business-capabilities.md) ·
[Projects, evaluations, and reconciliation](docs/business-workbench.md)

## Audit and refine the contract

```bash
pnpm anvil assess generated/inventory
pnpm anvil lint generated/inventory
pnpm anvil distill generated/inventory
```

Assessment and lint identify contract weaknesses. Distillation identifies
candidate capability boundaries and overlap. The refinement workflow lets
Codex, Claude Code, Antigravity, or another harness investigate findings and
submit changes with evidence. Anvil validates proposals against their declared
scope and approval policy before application.

This supports investigation of ambiguous names, pagination, idempotency,
response shape, and confusing tool groups. It does not establish missing
business guarantees or automatically repair every finding. Change the source,
manifest, or reviewed refinement, then regenerate and verify the interfaces.
[Harness refinement protocol](docs/refinement-sdk.md).

## Generated interfaces

| Files | Purpose |
| --- | --- |
| `air.yaml` | Canonical operation model, called AIR (Anvil Intermediate Representation) |
| `cli/`, `mcp/` | Commands and MCP tools for approved operations or actions |
| `sdk/` | TypeScript, Python, Go, and Java clients |
| `skill/`, `plugin/` | Agent instructions, references, and supported harness hooks |
| `mock/`, `tests/`, `skill/evals/` | Fixtures and checks for generated behavior |
| `deploy/` | Runtime and infrastructure inputs |
| `targets/gemini-enterprise/` | Connector kit, generated separately with `anvil target gemini-enterprise` |

Generated files are outputs of the reviewed model. Manual edits are replaced
when regenerated. The CLI and MCP runtime need installed or linked Anvil
packages. Generated SDK sources can be vendored independently and use platform
standard libraries. Business clients also need the shared gateway.
[SDK guide](docs/client-sdks.md) · [Gemini Enterprise setup](docs/targets.md) ·
[Per-user API credentials](docs/identity-adapters.md#link-a-downstream-oauth-account).

## Verify before release

Use `certify` for agreement with AIR, `selftest` for local MCP behavior,
`conformance` for interface consistency, and `simulate` for policy scenarios.
`fuzz` adds stateful campaigns, failure shrinking, and replay across MCP, CLI,
CLI-over-MCP, and all four SDK languages.

Evidence records bind to a bundle hash. Changed bytes require fresh checks.
`anvil status` reports missing or stale evidence. `anvil publish` prepares an
operator plan; deployment and connector registration are separate steps.
[CI integration](docs/CI.md) · [Fuzzing](docs/fuzzing.md).

## Supported boundaries

Anvil also imports Google Discovery, OData metadata, Postman collections, and
review-only HAR captures. [Source support matrix](docs/SOURCE_FORMATS.md).

The runtime executes HTTP+JSON, GraphQL queries and mutations, and supported
SOAP document/literal operations. gRPC execution requires a declared JSON
transcoder. Streaming RPCs, GraphQL subscriptions, and SOAP RPC/encoded bindings
are refused. [Wire protocols](docs/wire-protocols.md).

Only approved operations are exposed. Unproven mutation idempotency disables
automatic retries. Required confirmation is checked before execution. Writes
that require durable deduplication fail when its store is unavailable.
Generating a request key does not prove that the upstream service honors it.

For other starting points:

| Input | Workflow |
| --- | --- |
| Gateway export | [Inventory and audit an estate](docs/gateways.md) |
| Application-server, .NET, or broker configuration | [Collect offline legacy evidence](docs/legacy-estates.md) |
| Existing MCP server | [Inspect and plan adoption](docs/adopting-mcp-servers.md) |

## Development

```bash
pnpm build
pnpm test
pnpm lint
pnpm typecheck
pnpm docs:check
pnpm --filter @anvil/docs build
```

[Architecture](docs/ARCHITECTURE.md) · [Manifest](docs/MANIFEST.md) ·
[Command reference](skills/anvil/reference/commands.md) ·
[Troubleshooting](docs/TROUBLESHOOTING.md) · [Product boundary](docs/PRODUCT_BOUNDARY.md)

The documentation site provides [llms.txt](https://vamsiramakrishnan.github.io/anvil/llms.txt)
and [llms-full.txt](https://vamsiramakrishnan.github.io/anvil/llms-full.txt).

Apache-2.0. See [LICENSE](LICENSE).

## Related projects

- [AIPlex](https://github.com/vamsiramakrishnan/aiplex/blob/v1.2.1/docs/anvil-mcp.md)
  can preview which read tools from `sdk/manifest.json` qualify for its MCP
  gateway. Registering an upstream and granting access are separate steps.
- [Branchyard](docs/branchyard.md) can give a coding harness a grant for
  specific operations. The Anvil fleet gateway checks the grant on each call
  and keeps upstream credentials out of the branch.
