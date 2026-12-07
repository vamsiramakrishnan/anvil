import type { OperationApprovalBinding } from "./approval-record.js";
import { hashCanonical } from "./hash.js";
import { Operation } from "./schema.js";

/** Schema version for `operation_digest` payloads (ADR-0032). */
export const OPERATION_DIGEST_VERSION = 1 as const;

/**
 * The exact ordered list of Operation property paths covered by
 * `operation_digest` v1 (ADR-0032).
 */
export const OPERATION_DIGEST_FIELDS = [
  "effect",
  "idempotency",
  "retries",
  "confirmation",
  "auth",
  "input",
  "output",
  "queryPolicy",
  "queryTemplate",
  "mcp.toolName",
  "cli.command",
  "cli.aliases",
  "displayName",
  "description",
  "skill.intentExamples",
] as const;

export type OperationDigestField = (typeof OPERATION_DIGEST_FIELDS)[number];

/**
 * Enforced runtime fields of `Operation.queryPolicy` (excluding non-enforced
 * review-gate `posture` prose). Absent policy hashes as `null`.
 */
function normalizedQueryPolicy(op: Operation): Record<string, unknown> | null {
  const qp = op.queryPolicy;
  if (!qp) return null;
  return {
    queryParam: qp.queryParam,
    dialect: qp.dialect,
    allowedStatements: qp.allowedStatements,
    singleStatementOnly: qp.singleStatementOnly,
    forbidComments: qp.forbidComments,
    ...(qp.maxRows !== undefined ? { maxRows: qp.maxRows } : {}),
    ...(qp.allowedTables !== undefined ? { allowedTables: qp.allowedTables } : {}),
  };
}

/** Enforced runtime fields of `Operation.queryTemplate`. Absent template hashes as `null`. */
function normalizedQueryTemplate(op: Operation): Record<string, unknown> | null {
  const qt = op.queryTemplate;
  if (!qt) return null;
  return {
    baseOperationId: qt.baseOperationId,
    template: qt.template,
    targetParam: qt.targetParam,
    dialect: qt.dialect,
  };
}

/**
 * Canonical reviewed-contract projection of an Operation for `operation_digest`
 * v1 (ADR-0032). Normalized through `Operation.parse` so defaulted fields hash
 * identically regardless of how the input document was constructed.
 */
export function operationDigestPayload(operation: Operation): Record<string, unknown> {
  const op = Operation.parse(operation);
  return {
    version: OPERATION_DIGEST_VERSION,
    effect: op.effect,
    idempotency: op.idempotency,
    retries: op.retries,
    confirmation: op.confirmation,
    auth: op.auth,
    input: op.input,
    output: op.output,
    queryPolicy: normalizedQueryPolicy(op),
    queryTemplate: normalizedQueryTemplate(op),
    mcp: { toolName: op.mcp.toolName },
    cli: { command: op.cli.command, aliases: op.cli.aliases },
    displayName: op.displayName,
    description: op.description,
    skill: { intentExamples: op.skill.intentExamples },
  };
}

/**
 * Lowercase 64-hex SHA-256 `operation_digest` v1 computed via `hashCanonical`
 * (key-sorted canonical JSON, ADR-0032).
 */
export function operationDigest(operation: Operation): string {
  return hashCanonical(operationDigestPayload(operation));
}

function fieldValueOf(op: Operation, field: OperationDigestField): unknown {
  switch (field) {
    case "effect":
      return op.effect;
    case "idempotency":
      return op.idempotency;
    case "retries":
      return op.retries;
    case "confirmation":
      return op.confirmation;
    case "auth":
      return op.auth;
    case "input":
      return op.input;
    case "output":
      return op.output;
    case "queryPolicy":
      return normalizedQueryPolicy(op);
    case "queryTemplate":
      return normalizedQueryTemplate(op);
    case "mcp.toolName":
      return op.mcp.toolName;
    case "cli.command":
      return op.cli.command;
    case "cli.aliases":
      return op.cli.aliases;
    case "displayName":
      return op.displayName;
    case "description":
      return op.description;
    case "skill.intentExamples":
      return op.skill.intentExamples;
  }
}

/** Per-field `hashCanonical` SHA-256 map over `OPERATION_DIGEST_FIELDS`. */
export function operationFieldDigests(operation: Operation): Record<OperationDigestField, string> {
  const op = Operation.parse(operation);
  const out = {} as Record<OperationDigestField, string>;
  for (const field of OPERATION_DIGEST_FIELDS) {
    out[field] = hashCanonical(fieldValueOf(op, field));
  }
  return out;
}

/** Construct the `Operation.approval` binding stamped on approval or adoption (ADR-0032). */
export function buildOperationApprovalBinding(operation: Operation): OperationApprovalBinding {
  const op = Operation.parse(operation);
  return {
    version: OPERATION_DIGEST_VERSION,
    digest: operationDigest(op),
    fields: operationFieldDigests(op),
  };
}

/**
 * Return the sorted list of digested property paths that differ between
 * `current` and a prior reviewed baseline (either a previous `Operation` or
 * recorded per-field digests from `Operation.approval.fields`).
 */
export function diffOperationDigestFields(
  current: Operation,
  baseline: {
    previousOperation?: Operation;
    fieldDigests?: Readonly<Record<string, string>>;
  },
): OperationDigestField[] {
  const currentFields = operationFieldDigests(current);
  const previousFields = baseline.previousOperation
    ? operationFieldDigests(baseline.previousOperation)
    : baseline.fieldDigests;
  if (!previousFields) return [];
  const changed: OperationDigestField[] = [];
  for (const field of OPERATION_DIGEST_FIELDS) {
    if (previousFields[field] !== currentFields[field]) {
      changed.push(field);
    }
  }
  return changed;
}
