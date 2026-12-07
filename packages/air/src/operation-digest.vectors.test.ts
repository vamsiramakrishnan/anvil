import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ApprovalRecord,
  buildOperationApprovalBinding,
  diffOperationDigestFields,
  OPERATION_DIGEST_FIELDS,
  Operation,
  type OperationDigestField,
  operationDigest,
  operationFieldDigests,
} from "./index.js";

interface OperationDigestVectors {
  version: number;
  operations: Array<{
    name: string;
    operation: Record<string, unknown>;
    digest: string;
    fields: Record<OperationDigestField, string>;
  }>;
}

const VECTORS: OperationDigestVectors = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./__vectors__/operation-digests.json", import.meta.url)),
    "utf8",
  ),
);

describe("operation_digest v1 golden vectors (ADR-0032)", () => {
  it("pins operationDigest and per-field digests byte for byte for frozen operations", () => {
    expect(VECTORS.version).toBe(1);
    expect(VECTORS.operations.length).toBeGreaterThanOrEqual(2);
    for (const entry of VECTORS.operations) {
      const op = Operation.parse(entry.operation);
      expect(operationDigest(op), `vector "${entry.name}" digest drifted`).toBe(entry.digest);
      expect(operationFieldDigests(op), `vector "${entry.name}" field digests drifted`).toEqual(
        entry.fields,
      );
    }
  });

  it("changes digest and names the exact field when any digested field changes", () => {
    const base = Operation.parse(VECTORS.operations[0]?.operation);
    const binding = buildOperationApprovalBinding(base);

    const mutations: Record<OperationDigestField, (op: Operation) => Operation> = {
      effect: (op) => ({ ...op, effect: { ...op.effect, reversible: true } }),
      idempotency: (op) => ({
        ...op,
        idempotency: { ...op.idempotency, key: "X-Request-Id" },
      }),
      retries: (op) => ({ ...op, retries: { ...op.retries, maxAttempts: 5 } }),
      confirmation: (op) => ({
        ...op,
        confirmation: { ...op.confirmation, humanApproval: true },
      }),
      auth: (op) => ({ ...op, auth: { ...op.auth, scopes: ["payments.admin"] } }),
      input: (op) => ({
        ...op,
        input: {
          ...op.input,
          params: [
            ...op.input.params,
            {
              name: "dry_run",
              in: "query",
              required: false,
              inferred: false,
              schema: { type: "boolean" },
            },
          ],
        },
      }),
      output: (op) => ({
        ...op,
        output: { ...op.output, description: "Updated output description." },
      }),
      queryPolicy: (op) => ({
        ...op,
        queryPolicy: {
          queryParam: "sql",
          dialect: "ansi",
          allowedStatements: ["select"],
          singleStatementOnly: true,
          forbidComments: true,
          allowedTables: ["orders"],
        },
      }),
      queryTemplate: (op) => ({
        ...op,
        queryTemplate: {
          baseOperationId: "db.query.run",
          template: "SELECT id FROM orders WHERE id = {id}",
          targetParam: "sql",
          dialect: "ansi",
        },
      }),
      "mcp.toolName": (op) => ({ ...op, mcp: { toolName: "payments_issue_refund" } }),
      "cli.command": (op) => ({ ...op, cli: { ...op.cli, command: "payments refund issue" } }),
      "cli.aliases": (op) => ({
        ...op,
        cli: { ...op.cli, aliases: [...op.cli.aliases, "refund"] },
      }),
      displayName: (op) => ({ ...op, displayName: "Issue refund" }),
      description: (op) => ({ ...op, description: "Updated model-facing description." }),
      "skill.intentExamples": (op) => ({
        ...op,
        skill: { intentExamples: [...op.skill.intentExamples, "reverse charge"] },
      }),
    };

    expect(Object.keys(mutations).sort()).toEqual([...OPERATION_DIGEST_FIELDS].sort());

    for (const field of OPERATION_DIGEST_FIELDS) {
      const mutated = Operation.parse(mutations[field](base));
      expect(operationDigest(mutated), `changing ${field} must change operationDigest`).not.toBe(
        binding.digest,
      );
      expect(diffOperationDigestFields(mutated, { previousOperation: base })).toEqual([field]);
      expect(diffOperationDigestFields(mutated, { fieldDigests: binding.fields })).toEqual([field]);
    }
  });

  it("changes digest when queryPolicy.allowedTables widens or is removed, while ignoring posture prose", () => {
    const queryVector = VECTORS.operations.find((v) => v.name === "query_passthrough_guarded");
    expect(queryVector).toBeDefined();
    const base = Operation.parse(queryVector?.operation);
    const binding = buildOperationApprovalBinding(base);

    const widened = Operation.parse({
      ...base,
      queryPolicy: {
        ...base.queryPolicy,
        allowedTables: ["orders", "secrets"],
      },
    });
    expect(operationDigest(widened)).not.toBe(binding.digest);
    expect(diffOperationDigestFields(widened, { previousOperation: base })).toEqual([
      "queryPolicy",
    ]);

    const { allowedTables: _removed, ...withoutAllowlist } = base.queryPolicy as NonNullable<
      Operation["queryPolicy"]
    >;
    const unrestricted = Operation.parse({
      ...base,
      queryPolicy: withoutAllowlist,
    });
    expect(operationDigest(unrestricted)).not.toBe(binding.digest);
    expect(diffOperationDigestFields(unrestricted, { fieldDigests: binding.fields })).toEqual([
      "queryPolicy",
    ]);

    const postureEdited = Operation.parse({
      ...base,
      queryPolicy: {
        ...base.queryPolicy,
        posture: "Updated human rationale prose only.",
      },
    });
    expect(operationDigest(postureEdited)).toBe(binding.digest);
    expect(diffOperationDigestFields(postureEdited, { previousOperation: base })).toEqual([]);
  });

  it("ignores approval bookkeeping and non-contract metadata fields", () => {
    const base = Operation.parse(VECTORS.operations[0]?.operation);
    const binding = buildOperationApprovalBinding(base);
    const annotated = Operation.parse({
      ...base,
      state: "approved",
      approval: binding,
      reviewNotes: ["Reviewed by security team."],
      tags: ["payments", "v2"],
      deprecated: true,
      capabilityId: "payments.refunds",
    });
    expect(operationDigest(annotated)).toBe(binding.digest);
    expect(diffOperationDigestFields(annotated, { previousOperation: base })).toEqual([]);
  });

  it("keeps ApprovalRecord schemaVersion 1 backward-compatible with logs lacking operationDigest", () => {
    const legacy = ApprovalRecord.parse({
      schemaVersion: 1,
      recordedAt: "2026-09-20T10:00:00.000Z",
      reviewer: "ana",
      action: "approve_operations",
      subjects: [
        {
          kind: "operation",
          id: "payments.refunds.create",
          from: "review_required",
          to: "approved",
        },
      ],
      bundleHash: { before: "a".repeat(64), after: "b".repeat(64) },
    });
    expect(legacy.subjects[0]?.operationDigest).toBeUndefined();

    const digest = VECTORS.operations[0]?.digest as string;
    const withDigest = ApprovalRecord.parse({
      ...legacy,
      subjects: [
        {
          kind: "operation",
          id: "payments.refunds.create",
          from: "review_required",
          to: "approved",
          operationDigest: digest,
        },
      ],
    });
    expect(withDigest.subjects[0]?.operationDigest).toBe(digest);
  });
});
