# ADR-0032: Operation approval digest (`operation_digest` v1)

**Status:** Accepted

## Context

In AIR, approval of an operation has been stored solely as the boolean-like lifecycle state `state: "approved"` on `Operation` (`packages/air/src/schema.ts`). If an upstream specification or manifest changes an operation's effect, idempotency contract, retry policy, confirmation gate, auth requirement, input or output schema, tool name, CLI command, or model-facing description after review, the operation stayed `approved` across recompile and reprojection.

Existing approval records in `.anvil/approvals.jsonl` (`schemaVersion: 1`) record who decided which operation transitioned from which state to which state, plus the bundle hash before and after. They do not record a digest of the operation semantics that the reviewer actually inspected.

This ADR introduces `operation_digest` v1 to bind every operation approval to a deterministic digest of the reviewed operation contract, without breaking existing AIR files or `schemaVersion: 1` approval logs.

## Decision

### 1. Definition of `operation_digest` v1

`operation_digest` v1 is the lowercase 64-character hexadecimal SHA-256 hash computed with `@anvil/air`'s existing `hashCanonical` (key-sorted canonical JSON, not the RFC 8785 JCS canonicalizer used by cross-language MCP tool descriptor digests) over the following versioned payload:

```json
{
  "version": 1,
  "effect": "<Operation.effect>",
  "idempotency": "<Operation.idempotency>",
  "retries": "<Operation.retries>",
  "confirmation": "<Operation.confirmation>",
  "auth": "<Operation.auth>",
  "input": "<Operation.input>",
  "output": "<Operation.output>",
  "queryPolicy": "<enforced fields of Operation.queryPolicy or null>",
  "queryTemplate": "<enforced fields of Operation.queryTemplate or null>",
  "mcp": { "toolName": "<Operation.mcp.toolName>" },
  "cli": {
    "command": "<Operation.cli.command>",
    "aliases": "<Operation.cli.aliases>"
  },
  "displayName": "<Operation.displayName>",
  "description": "<Operation.description>",
  "skill": { "intentExamples": "<Operation.skill.intentExamples>" }
}
```

Before hashing, the operation is normalized through the `Operation` Zod schema (`packages/air/src/schema.ts`) so defaulted fields produce identical digests regardless of whether optional defaults were spelled out.

#### Property-path mapping (`packages/air/src/schema.ts`)

| Logical field | Property path on `Operation` | What it covers |
| --- | --- | --- |
| Effect | `effect` | `kind`, `action`, `resource`, `risk`, `reversible`, and ADR-0030 effect contract (`class`, `inverse`, `compensate`, `lookup`, `draft`). |
| Idempotency | `idempotency` | `mode`, `mechanism`, `key`, `keyDerivation`. |
| Retry policy | `retries` | `mode`, `basis`, `maxAttempts`, `backoff`, `baseDelayMs`, `maxDelayMs`, `retryOn`. |
| Confirmation | `confirmation` | `required`, `reason`, `risk`, `humanApproval`. |
| Auth | `auth` | `type`, `scopes`, `principal`, `secretSource`, `credentialProfile`, `location`, `paramName`, `scheme`, `provider`, `tls`. |
| Input schema | `input` | `params`, `body`, `schema` (including parameter and body field schemas and descriptions). |
| Output schema | `output` | `schemaRef`, `schema`, `description`, `successStatuses`, `headers`, `agentProjection`. |
| Query policy | `queryPolicy` | Runtime-enforced grammar policy fields (`queryParam`, `dialect`, `allowedStatements`, `singleStatementOnly`, `forbidComments`, `maxRows`, `allowedTables`; non-enforced `posture` prose excluded), or `null` when absent. |
| Query template | `queryTemplate` | Runtime-enforced derived query template fields (`baseOperationId`, `template`, `targetParam`, `dialect`), or `null` when absent. |
| MCP tool name | `mcp.toolName` | Served MCP tool identifier. |
| CLI command | `cli.command` | Served CLI command path. |
| CLI aliases | `cli.aliases` | Served CLI command aliases. |
| Display name | `displayName` | Model- and human-facing operation title. |
| Description | `description` | Model-facing operation description. |
| Skill intents | `skill.intentExamples` | Model-facing routing and intent phrases. |

Non-contract bookkeeping fields (`state`, `approval`, `reviewNotes`, `evidence`, `disclosureCost`, `tags`, `deprecated`, `capabilityId`) are excluded from `operation_digest` v1 so recording an approval or re-measuring disclosure cost never invalidates the digest.

`operationDigest(operation)` and its helpers live in `packages/air/src/operation-digest.ts`, exported alongside `contractHash` from `@anvil/air`.

### 2. Storage in AIR and `approvals.jsonl`

The digest is stored in two places, both optional so existing bundles and logs remain valid without schema migration:

1. **AIR `Operation.approval` (optional, never defaulted):**
   ```ts
   {
     version: 1,
     digest: "<64-hex sha256>",
     fields?: Record<OperationDigestField, "<64-hex sha256>">
   }
   ```
   Storing per-field `hashCanonical` digests in `fields` alongside the overall `digest` allows compile and reproject paths to name every changed field even when the prior `Operation` body is not on disk. Because `approval` is optional and never defaulted, existing AIR documents without it parse unchanged and produce identical `contractHash` outputs.

2. **`ApprovalRecordSubject.operationDigest` (optional):**
   `ApprovalRecordSubject` (`packages/air/src/approval-record.ts`) gains an optional `operationDigest` 64-hex string field. `ApprovalRecord.schemaVersion` remains `1`, and existing `.anvil/approvals.jsonl` entries without `operationDigest` continue to parse unchanged.

### 3. Demotion on compile and reproject

Whenever an `AirDocument` is compiled (`compileSource` / `compileBundle`) or reprojected (`stageReprojection` / `reprojectBundleAtomically` in `packages/generators/src/bundle-reproject.ts`), Anvil reconciles every approved operation's digest against `operationDigest(op)`:

- **Matched digest:** An unchanged recompile or reprojection preserves `state: "approved"` and carries the `approval` binding forward.
- **Mismatched digest:** The operation is demoted to `state: "review_required"`, retains the prior reviewed `approval` baseline (so repeated recompiles against a manifest declaring `state: approved` continue to detect the mismatch rather than falling back to a legacy approval), and emits a warning diagnostic with code `approval/digest_mismatch` naming every changed property path from the table above.
- **No tightening exception in v1:** Any change to any digested field demotes the operation. Determining whether a semantic edit strictly tightens safety is deferred to a future version.

### 4. Legacy approvals and `anvil approve --adopt`

Approved operations without an `approval.digest` (legacy AIR files or manifest `state: approved` entries compiled without a prior stamped digest) are **never silently demoted**. Instead:

- Compile and reproject emit a warning diagnostic with code `approval/legacy_missing_digest` naming the operation and instructing the reviewer to inspect it and run `anvil approve --adopt <bundle> <operation-id...>`.
- `anvil approve --adopt <path> <operation-id...>` verifies that each named operation is already `approved` (refusing unapproved operations with `approval/adopt_requires_approved` and already-drifted operations with `approval/adopt_digest_drifted`), stamps `Operation.approval` with its current `operation_digest` v1, records an `approve_operations` entry in `.anvil/approvals.jsonl` (`from: "approved"`, `to: "approved"`, `operationDigest: <digest>`), and reprojects the bundle atomically.

### 5. Non-goals

- Strict serve-time verification of `operation_digest` in `runtime/server.js` is out of scope for this ADR.
- Replacing `hashCanonical` with RFC 8785 JCS is out of scope; cross-language MCP descriptor digests are specified separately.

## Consequences

- Editing any safety-relevant or model-facing field of an approved operation automatically revokes its approval on the next compile or reproject and tells the operator exactly which fields changed.
- Existing bundles and `schemaVersion: 1` approval logs continue to parse and run without silent breakage, while surfacing an actionable warning until adopted with `anvil approve --adopt`.
- Every `anvil approve` and `anvil approve --adopt` decision now leaves a cryptographic link between the reviewer's record in `.anvil/approvals.jsonl` and the reviewed operation fields.
