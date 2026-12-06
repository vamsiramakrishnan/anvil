import { z } from "zod";

/**
 * Canonical enums and taxonomies shared by every Anvil stage and artifact.
 * These are the vocabulary of AIR: if a value is not listed here, the compiler
 * does not understand it, and the safety validator will flag it.
 */

/**
 * What an operation does to upstream state. This binary is the **safety core** —
 * the retry engine, confirmation gate, and idempotency ledger all pivot on it,
 * so it stays deliberately coarse and conservative (unknown ⇒ mutation).
 */
export const EffectKind = z.enum(["read", "mutation"]);
export type EffectKind = z.infer<typeof EffectKind>;

/**
 * The richer, *descriptive* action verb layered over `EffectKind`. Real systems
 * are messier than read/write, and agents route better on intent than on HTTP
 * verbs. This never overrides the safety core — it refines discovery, naming,
 * and tool metadata. Read-family: list/get/search/export/simulate/validate/poll.
 * Mutation-family: create/update/replace/delete/send/execute/approve/cancel/reserve.
 */
export const OperationAction = z.enum([
  "list",
  "get",
  "search",
  "export",
  "simulate",
  "validate",
  "poll",
  "create",
  "update",
  "replace",
  "delete",
  "send",
  "execute",
  "approve",
  "cancel",
  "reserve",
  "other",
]);
export type OperationAction = z.infer<typeof OperationAction>;

/**
 * What undoing an effect means, decided by the operation (never guessed by a
 * caller): `reversible` — a true inverse leaves the world as it was;
 * `compensable` — a cancelling action exists but leaves a trace (close, not
 * delete; refund); `irreversible` — no undo; `read` — changes nothing. The
 * contract with Branchyard's effect ledger (ADR-0030).
 */
export const EffectClass = z.enum(["read", "reversible", "compensable", "irreversible"]);
export type EffectClass = z.infer<typeof EffectClass>;

/** Read-family actions — those that (descriptively) have no side effect. */
export const READ_ACTIONS: readonly OperationAction[] = [
  "list",
  "get",
  "search",
  "export",
  "simulate",
  "validate",
  "poll",
];

/** Blast radius of an operation. Drives confirmation defaults. */
export const RiskLevel = z.enum(["none", "low", "medium", "high", "financial", "destructive"]);
export type RiskLevel = z.infer<typeof RiskLevel>;

/**
 * Idempotency classification (spec §12). Determines whether a mutation may be
 * retried automatically.
 *   natural       — repeat is a no-op by construction (e.g. PUT by stable id)
 *   key_supported — an idempotency key is accepted but optional
 *   client_id     — caller supplies a deterministic resource id
 *   required      — an idempotency key MUST be present before execution
 *   none          — not idempotent; never auto-retry, always confirm
 */
export const IdempotencyMode = z.enum([
  "natural",
  "key_supported",
  "client_id",
  "required",
  "none",
]);
export type IdempotencyMode = z.infer<typeof IdempotencyMode>;

/** Where an idempotency key is carried. */
export const IdempotencyMechanism = z.enum(["header", "query", "body", "path", "none"]);
export type IdempotencyMechanism = z.infer<typeof IdempotencyMechanism>;

/** How an idempotency key is produced when not supplied verbatim. */
export const KeyDerivation = z.enum(["request_fingerprint", "client_supplied", "none"]);
export type KeyDerivation = z.infer<typeof KeyDerivation>;

/** Retry posture. `safe` retries transient failures; `none` never auto-retries. */
export const RetryMode = z.enum(["safe", "none"]);
export type RetryMode = z.infer<typeof RetryMode>;

/**
 * *Why* a retry posture holds — a descriptive basis over the `safe|none` gate.
 * Makes the retry decision auditable without changing the hot-path binary.
 *   read_safe            — a read; safe to repeat
 *   natural_idempotent   — repeat is a no-op by construction (PUT/DELETE by id)
 *   idempotency_key      — safe only because a key dedups the write
 *   ledger_guarded       — a durable ledger prevents duplicate execution
 *   transport_only       — only pre-send transport errors may be retried
 *   unproven             — idempotency could not be proven; never auto-retry
 */
export const RetryBasis = z.enum([
  "read_safe",
  "natural_idempotent",
  "idempotency_key",
  "ledger_guarded",
  "transport_only",
  "unproven",
]);
export type RetryBasis = z.infer<typeof RetryBasis>;

/**
 * Whose authority a call executes under — the decisive question for agent tools
 * (is it acting as the service, the end user, or on someone's behalf?).
 */
export const AuthPrincipal = z.enum([
  "anonymous",
  "service",
  "end_user",
  "delegated",
  "impersonation",
]);
export type AuthPrincipal = z.infer<typeof AuthPrincipal>;

/** Where the credential material is sourced at runtime (never the secret itself). */
export const SecretSource = z.enum(["none", "env", "secret_manager", "workload_identity", "vault"]);
export type SecretSource = z.infer<typeof SecretSource>;

export const BackoffStrategy = z.enum(["exponential_jitter", "exponential", "fixed", "none"]);
export type BackoffStrategy = z.infer<typeof BackoffStrategy>;

/**
 * Normalized transient failure conditions (spec §11). HTTP numeric statuses
 * are normalized to `http_<code>` so retry policy is transport-agnostic.
 */
export const RetryCondition = z.enum([
  "timeout",
  "connection_reset",
  "dns_failure",
  "http_408",
  "http_429",
  "http_500",
  "http_502",
  "http_503",
  "http_504",
  "grpc_unavailable",
  "grpc_deadline_exceeded",
  "soap_transport_fault",
]);
export type RetryCondition = z.infer<typeof RetryCondition>;

/** Operation approval lifecycle (spec §17). Only `approved` is exposed by default. */
export const OperationState = z.enum([
  "generated",
  "review_required",
  "approved",
  "deprecated",
  "blocked",
]);
export type OperationState = z.infer<typeof OperationState>;

/**
 * Explicit review lifecycle of a **capability grouping** — orthogonal to the
 * derived member `state`. `state` summarizes what the member operations are;
 * `lifecycle` records what a reviewer decided about the grouping itself.
 * Discovery always yields `proposed`; only an `approved` capability may be
 * compiled into a capability bundle (`anvil build`).
 */
export const CapabilityLifecycle = z.enum(["proposed", "approved", "rejected", "deprecated"]);
export type CapabilityLifecycle = z.infer<typeof CapabilityLifecycle>;

/** Supported authentication schemes (spec §13). */
export const AuthType = z.enum([
  "none",
  "api_key",
  "basic",
  "oauth2_client_credentials",
  "oauth2_authorization_code",
  "oauth2_on_behalf_of",
  "jwt_bearer",
  "mtls",
  "custom_header",
  "workload_identity",
]);
export type AuthType = z.infer<typeof AuthType>;

/** The Anvil error taxonomy (spec §10). Every failure maps to exactly one code. */
export const ErrorCode = z.enum([
  "validation_error",
  "auth_required",
  "permission_denied",
  "not_found",
  "conflict",
  "rate_limited",
  "upstream_timeout",
  "upstream_unavailable",
  "unsafe_retry_blocked",
  "confirmation_required",
  "idempotency_required",
  "idempotency_ledger_unavailable",
  "schema_mismatch",
  "unsupported_operation",
  "policy_denied",
  "unknown_upstream_error",
]);
/**
 * Stable, operator-matchable sub-codes carried in a `policy_denied` /
 * `rate_limited` error's `details.code` (fleet runtime): a local refusal
 * that never reached the upstream, never retried. These are NOT members of
 * `ErrorCode` itself — the wire error taxonomy stays exactly the 16 flat
 * codes above (every generated SDK mirrors that list verbatim), so a fleet
 * refusal reuses the closed `policy_denied`/`rate_limited` codes and adds
 * this narrower reason underneath, in `details.code`, rather than growing
 * the taxonomy every serving surface and SDK has to keep in sync.
 */
export const FLEET_POLICY_CODE = z.enum([
  "policy/scope_denied",
  "policy/rate_limited",
  "policy/budget_exhausted",
  "policy/principal_unresolved",
  "policy/grant_denied",
  "policy/grant_confirmation_required",
]);
export type FleetPolicyCode = z.infer<typeof FLEET_POLICY_CODE>;
export type ErrorCode = z.infer<typeof ErrorCode>;

/** HTTP verbs, as they appear in source specs. */
export const HttpMethod = z.enum([
  "get",
  "put",
  "post",
  "delete",
  "patch",
  "head",
  "options",
  "trace",
]);
export type HttpMethod = z.infer<typeof HttpMethod>;

/** Where a request parameter lives. */
export const ParamLocation = z.enum(["path", "query", "header", "cookie", "body"]);
export type ParamLocation = z.infer<typeof ParamLocation>;

/**
 * OpenAPI parameter serialization styles. Optional on a `Param` and never
 * defaulted (so an AIR document from before the field hashes the same); the
 * per-location default is resolved by `param-style.ts` at bind time.
 */
export const ParamStyle = z.enum([
  "form",
  "simple",
  "spaceDelimited",
  "pipeDelimited",
  "deepObject",
]);
export type ParamStyle = z.infer<typeof ParamStyle>;

/** Source spec kinds Anvil can parse (only `openapi` is wired in the MVP).
 *  `mcp` is a captured MCP server surface adopted as a source (Increment 6).
 *  `har` is an HTTP Archive traffic capture — recorded requests, never a
 *  declared contract. Every operation compiled from a `har` source is capped
 *  at `review_required` and its safety claims at low confidence (see
 *  `packages/compiler/src/har-posture.ts`); this is enforced at compile time,
 *  not by this enum, which only says the kind exists. */
export const SourceKind = z.enum([
  "openapi",
  "swagger",
  "wsdl",
  "protobuf",
  "graphql",
  "discovery",
  "postman",
  "odata",
  "har",
  "mcp",
]);
export type SourceKind = z.infer<typeof SourceKind>;

/**
 * Interaction archetype — the *shape* of how an agent interacts with an
 * operation, orthogonal to its effect/risk classification (confirmation and
 * retry policy stay decided by their own classifiers, never implied here).
 *   transaction       — a state-changing call an agent makes once, on purpose
 *   search            — a read that filters/lists; results may need paging
 *   query_passthrough — a query-language string passes through unconstrained
 *   long_running      — returns before completion; progress is polled
 *   bulk              — operates on many records per call
 *   file_transfer     — moves file content rather than structured data
 *   webhook_receiver  — receiver-only; never a directly-callable MCP tool,
 *                       wired through `AsyncContract.webhook` instead
 *   stream_source     — a subscription observed through a *bounded window*:
 *                       the call opens the stream, collects until the event or
 *                       time bound in `StreamContract`, and returns what
 *                       arrived. It stays a directly-callable read precisely
 *                       because the bound is what makes it terminate — an
 *                       unbounded stream has no single result, no one execution
 *                       record, and nothing for retry or idempotency to mean.
 */
export const InteractionArchetype = z.enum([
  "transaction",
  "search",
  "query_passthrough",
  "long_running",
  "bulk",
  "file_transfer",
  "webhook_receiver",
  "stream_source",
]);
export type InteractionArchetype = z.infer<typeof InteractionArchetype>;

/**
 * Whether an operation is a directly-callable tool on every agent surface —
 * the MCP server, the client SDKs, and a harness package's CLI, skill and
 * `harness.json`. A `webhook_receiver` is not: it is receiver-only, wired
 * through `AsyncContract.webhook`. The one predicate every surface filters by,
 * so they never disagree about what an agent can call.
 */
export function isDirectlyCallable(op: { archetype?: InteractionArchetype | undefined }): boolean {
  return op.archetype !== "webhook_receiver";
}

/** Diagnostic severity emitted by the validator. */
export const DiagnosticLevel = z.enum(["error", "warning", "info"]);
export type DiagnosticLevel = z.infer<typeof DiagnosticLevel>;

/**
 * SQL dialects accepted on query templates and query policies. Warehouse
 * dialects (bigquery, snowflake, redshift, databricks) are parsed by the
 * authoring-time analyzer against their real grammar. At runtime each
 * collapses to a lexical family (see `@anvil/grammar`'s `lexicalFamily`); the
 * deployed tokenizer never carries warehouse-specific rules.
 */
export const SQL_DIALECTS = [
  "ansi",
  "postgres",
  "mysql",
  "bigquery",
  "snowflake",
  "redshift",
  "databricks",
] as const;
