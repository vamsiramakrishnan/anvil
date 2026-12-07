import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AirDocument,
  APPROVAL_RECORD_FILE,
  loadAirDocument,
  OPERATION_DIGEST_FIELDS,
  Operation,
  type OperationDigestField,
  operationDigest,
} from "@anvil/air";
import { compile, reconcileApprovalDigests } from "@anvil/compiler";
import { afterEach, describe, expect, it } from "vitest";
import { AdoptionError, adoptApprovalsInBundle } from "./approval-adopt.js";
import { readApprovalRecords } from "./approval-record.js";
import { generateBundle, writeBundle } from "./bundle.js";
import { approveOperationsInBundle, reprojectBundleAtomically } from "./bundle-reproject.js";

const SPEC = `openapi: 3.0.3
info: { title: Orders, version: 1.0.0 }
servers:
  - url: https://orders.example.test
paths:
  /orders/{order_id}:
    get:
      operationId: getOrder
      summary: Get order
      description: Fetch one order by id.
      parameters:
        - { name: order_id, in: path, required: true, schema: { type: string } }
      responses:
        "200":
          description: Order found.
          content:
            application/json:
              schema:
                type: object
                properties:
                  id: { type: string }
    post:
      operationId: cancelOrder
      summary: Cancel order
      description: Cancel an active order.
      parameters:
        - { name: order_id, in: path, required: true, schema: { type: string } }
      responses:
        "200":
          description: Order cancelled.
          content:
            application/json:
              schema:
                type: object
                properties:
                  cancelled: { type: boolean }
`;

const LEGACY_MANIFEST = `operations:
  getOrder:
    state: approved
`;

const dirs: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "anvil-approval-digest-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

function readBundleAir(dir: string): AirDocument {
  return loadAirDocument(JSON.parse(readFileSync(join(dir, "air.json"), "utf8")));
}

describe("operation_digest v1 compile, reproject, and adopt lifecycle (ADR-0032)", () => {
  it("demotes an approved operation on a change to any digested field and names the field (no tightening exception)", async () => {
    const dir = scratch();
    const initial = await compile({ spec: SPEC, serviceId: "orders" });
    writeBundle(dir, generateBundle(initial));
    const targetId = initial.operations.find((op) => op.canonicalName === "cancel_order")?.id;
    if (!targetId) throw new Error("missing cancel_order");

    approveOperationsInBundle(dir, [targetId], {}, { reviewer: "alice" });
    const approvedAir = readBundleAir(dir);
    const approvedOp = approvedAir.operations.find((op) => op.id === targetId);
    expect(approvedOp?.state).toBe("approved");
    expect(approvedOp?.approval?.digest).toBe(operationDigest(approvedOp as Operation));

    const mutations: Record<OperationDigestField, (op: Operation) => Operation> = {
      effect: (op) => ({ ...op, effect: { ...op.effect, reversible: true } }),
      idempotency: (op) => ({
        ...op,
        idempotency: { ...op.idempotency, mode: "natural" },
      }),
      // Retry policy changes (including tightening) demote in v1.
      retries: (op) => ({ ...op, retries: { ...op.retries, baseDelayMs: 500 } }),
      confirmation: (op) => ({
        ...op,
        confirmation: { ...op.confirmation, required: true, humanApproval: true },
      }),
      auth: (op) => ({ ...op, auth: { ...op.auth, scopes: ["orders.cancel"] } }),
      input: (op) => ({
        ...op,
        input: {
          ...op.input,
          params: [
            ...op.input.params,
            {
              name: "reason",
              in: "query",
              required: false,
              inferred: false,
              schema: { type: "string" },
            },
          ],
        },
      }),
      output: (op) => ({
        ...op,
        output: { ...op.output, description: "Changed output description." },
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
          baseOperationId: "orders.query",
          template: "SELECT id FROM orders WHERE id = {order_id}",
          targetParam: "sql",
          dialect: "ansi",
        },
      }),
      "mcp.toolName": (op) => ({ ...op, mcp: { toolName: "orders_cancel_v2" } }),
      "cli.command": (op) => ({ ...op, cli: { ...op.cli, command: "orders cancel-v2" } }),
      "cli.aliases": (op) => ({
        ...op,
        cli: { ...op.cli, aliases: [...op.cli.aliases, "cancel"] },
      }),
      displayName: (op) => ({ ...op, displayName: "Cancel order (updated)" }),
      description: (op) => ({ ...op, description: "Updated model-facing description." }),
      "skill.intentExamples": (op) => ({
        ...op,
        skill: { intentExamples: [...op.skill.intentExamples, "abort an order"] },
      }),
    };

    expect(Object.keys(mutations).sort()).toEqual([...OPERATION_DIGEST_FIELDS].sort());

    // Every digested field change demotes during reconciliation and names that exact field.
    const reviewedDigest = approvedOp?.approval?.digest;
    for (const field of OPERATION_DIGEST_FIELDS) {
      const candidate = loadAirDocument(structuredClone(approvedAir));
      candidate.operations = candidate.operations.map((op) =>
        op.id === targetId ? Operation.parse(mutations[field](op)) : op,
      );
      const outcome = reconcileApprovalDigests(candidate, approvedAir);
      expect(outcome.demoted, `field ${field} must demote`).toHaveLength(1);
      expect(outcome.demoted[0]?.changedFields).toEqual([field]);
      const demotedOp = candidate.operations.find((op) => op.id === targetId);
      expect(demotedOp?.state).toBe("review_required");
      // The reviewed baseline stays attached so repeated recompiles keep enforcing the mismatch.
      expect(demotedOp?.approval?.digest).toBe(reviewedDigest);
      const diag = candidate.diagnostics.find(
        (d) => d.code === "approval/digest_mismatch" && d.operationId === targetId,
      );
      expect(diag?.message).toContain(field);
    }

    // Explicitly verify tightening (reducing retries.maxAttempts on an approved read) also demotes.
    const readId = initial.operations.find((op) => op.canonicalName === "get_order")?.id as string;
    approveOperationsInBundle(dir, [readId], {}, { reviewer: "alice" });
    const withApprovedRead = readBundleAir(dir);
    const readOp = withApprovedRead.operations.find((op) => op.id === readId) as Operation;
    expect(readOp.retries.maxAttempts).toBeGreaterThan(1);
    const tightened = loadAirDocument(structuredClone(withApprovedRead));
    tightened.operations = tightened.operations.map((op) =>
      op.id === readId
        ? Operation.parse({ ...op, retries: { ...op.retries, maxAttempts: 1 } })
        : op,
    );
    const tightenedOutcome = reconcileApprovalDigests(tightened, withApprovedRead);
    expect(tightenedOutcome.demoted).toHaveLength(1);
    expect(tightenedOutcome.demoted[0]?.changedFields).toEqual(["retries"]);

    // Reprojection enforces the same demotion on disk while retaining the reviewed baseline.
    const editedAir = readBundleAir(dir);
    editedAir.operations = editedAir.operations.map((op) =>
      op.id === targetId ? { ...op, description: "Silently edited description." } : op,
    );
    reprojectBundleAtomically(dir, editedAir);
    const reprojected = readBundleAir(dir);
    const afterOp = reprojected.operations.find((op) => op.id === targetId);
    expect(afterOp?.state).toBe("review_required");
    expect(afterOp?.approval?.digest).toBe(reviewedDigest);
    expect(
      reprojected.diagnostics.some(
        (d) =>
          d.code === "approval/digest_mismatch" &&
          d.operationId === targetId &&
          d.message.includes("description"),
      ),
    ).toBe(true);
  });

  it("keeps approval across an unchanged recompile and demotes when spec changes", async () => {
    const dir = scratch();
    const initial = await compile({ spec: SPEC, serviceId: "orders" });
    writeBundle(dir, generateBundle(initial));
    const targetId = initial.operations.find((op) => op.canonicalName === "get_order")?.id;
    if (!targetId) throw new Error("missing get_order");

    approveOperationsInBundle(dir, [targetId], {}, { reviewer: "alice" });
    const approvedAir = readBundleAir(dir);

    // Unchanged recompile preserves the approval and digest binding.
    const unchanged = await compile({
      spec: SPEC,
      serviceId: "orders",
      previousAir: approvedAir,
    });
    const keptOp = unchanged.operations.find((op) => op.id === targetId);
    expect(keptOp?.state).toBe("approved");
    expect(keptOp?.approval?.digest).toBe(
      approvedAir.operations.find((o) => o.id === targetId)?.approval?.digest,
    );

    // Spec description change demotes the operation and names `description`.
    const changedSpec = SPEC.replace("Fetch one order by id.", "Fetch an order including PII.");
    const drifted = await compile({
      spec: changedSpec,
      serviceId: "orders",
      previousAir: approvedAir,
    });
    const demotedOp = drifted.operations.find((op) => op.id === targetId);
    expect(demotedOp?.state).toBe("review_required");
    expect(
      drifted.diagnostics.some(
        (d) =>
          d.code === "approval/digest_mismatch" &&
          d.operationId === targetId &&
          d.message.includes("description"),
      ),
    ).toBe(true);
  });

  it("preserves digest demotions across repeated recompiles for manifest state: approved operations", async () => {
    const dir = scratch();
    const initial = await compile({
      spec: SPEC,
      manifest: LEGACY_MANIFEST,
      serviceId: "orders",
    });
    const targetId = initial.operations.find((op) => op.canonicalName === "get_order")?.id;
    if (!targetId) throw new Error("missing get_order");

    // Adopt the manifest-approved operation so it carries an operation_digest v1 binding.
    writeBundle(dir, generateBundle(initial));
    adoptApprovalsInBundle(dir, [targetId], {}, { reviewer: "alice" });
    const adoptedAir = readBundleAir(dir);
    const reviewedDigest = adoptedAir.operations.find((op) => op.id === targetId)?.approval?.digest;
    expect(reviewedDigest).toMatch(/^[0-9a-f]{64}$/);

    // First recompile with drifted spec demotes to review_required.
    const changedSpec = SPEC.replace("Fetch one order by id.", "Fetch order with billing secrets.");
    const firstDrifted = await compile({
      spec: changedSpec,
      manifest: LEGACY_MANIFEST,
      serviceId: "orders",
      previousAir: adoptedAir,
    });
    const firstOp = firstDrifted.operations.find((op) => op.id === targetId);
    expect(firstOp?.state).toBe("review_required");
    expect(firstOp?.approval?.digest).toBe(reviewedDigest);
    expect(
      firstDrifted.diagnostics.some(
        (d) => d.code === "approval/digest_mismatch" && d.operationId === targetId,
      ),
    ).toBe(true);

    // Second recompile with the SAME changed spec and unchanged manifest MUST stay demoted
    // and MUST NOT treat the operation as a legacy approval.
    const secondDrifted = await compile({
      spec: changedSpec,
      manifest: LEGACY_MANIFEST,
      serviceId: "orders",
      previousAir: firstDrifted,
    });
    const secondOp = secondDrifted.operations.find((op) => op.id === targetId);
    expect(secondOp?.state).toBe("review_required");
    expect(secondOp?.approval?.digest).toBe(reviewedDigest);
    expect(
      secondDrifted.diagnostics.some(
        (d) => d.code === "approval/digest_mismatch" && d.operationId === targetId,
      ),
    ).toBe(true);
    expect(
      secondDrifted.diagnostics.some(
        (d) => d.code === "approval/legacy_missing_digest" && d.operationId === targetId,
      ),
    ).toBe(false);

    // Explicit `anvil approve` after reviewing the changed contract stamps the new digest.
    writeBundle(dir, generateBundle(secondDrifted));
    approveOperationsInBundle(dir, [targetId], {}, { reviewer: "alice" });
    const reapprovedAir = readBundleAir(dir);
    const reapprovedOp = reapprovedAir.operations.find((op) => op.id === targetId) as Operation;
    expect(reapprovedOp.state).toBe("approved");
    expect(reapprovedOp.approval?.digest).toBe(operationDigest(reapprovedOp));
    expect(reapprovedOp.approval?.digest).not.toBe(reviewedDigest);

    // Subsequent unchanged recompile keeps the newly approved operation approved.
    const afterReapproval = await compile({
      spec: changedSpec,
      manifest: LEGACY_MANIFEST,
      serviceId: "orders",
      previousAir: reapprovedAir,
    });
    expect(afterReapproval.operations.find((op) => op.id === targetId)?.state).toBe("approved");
  });

  it("demotes an approved query-passthrough operation when queryPolicy.allowedTables widens or is removed", async () => {
    const querySpec = `openapi: 3.0.3
info: { title: Warehouse, version: 1.0.0 }
servers:
  - url: https://warehouse.example.test
paths:
  /query:
    post:
      operationId: runSql
      summary: Run read query
      description: Execute a guarded read-only SQL query.
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [sql]
              properties:
                sql: { type: string }
      responses:
        "200":
          description: Query result rows.
          content:
            application/json:
              schema:
                type: object
                properties:
                  rows: { type: array, items: { type: object } }
`;
    const narrowManifest = `operations:
  runSql:
    state: approved
    query_policy:
      query_param: sql
      dialect: ansi
      allowed_statements: [select]
      single_statement_only: true
      forbid_comments: true
      max_rows: 100
      allowed_tables: [orders]
`;
    const widenedManifest = `operations:
  runSql:
    state: approved
    query_policy:
      query_param: sql
      dialect: ansi
      allowed_statements: [select]
      single_statement_only: true
      forbid_comments: true
      max_rows: 100
      allowed_tables: [orders, secrets]
`;
    const unrestrictedManifest = `operations:
  runSql:
    state: approved
    query_policy:
      query_param: sql
      dialect: ansi
      allowed_statements: [select]
      single_statement_only: true
      forbid_comments: true
      max_rows: 100
`;
    const dir = scratch();
    const initial = await compile({
      spec: querySpec,
      manifest: narrowManifest,
      serviceId: "warehouse",
    });
    const opId = initial.operations.find((op) => op.canonicalName === "run_sql")?.id;
    if (!opId) throw new Error("missing run_sql");

    writeBundle(dir, generateBundle(initial));
    adoptApprovalsInBundle(dir, [opId], {}, { reviewer: "alice" });
    const adoptedAir = readBundleAir(dir);

    const widened = await compile({
      spec: querySpec,
      manifest: widenedManifest,
      serviceId: "warehouse",
      previousAir: adoptedAir,
    });
    expect(widened.operations.find((op) => op.id === opId)?.state).toBe("review_required");
    expect(
      widened.diagnostics.some(
        (d) =>
          d.code === "approval/digest_mismatch" &&
          d.operationId === opId &&
          d.message.includes("queryPolicy"),
      ),
    ).toBe(true);

    const unrestricted = await compile({
      spec: querySpec,
      manifest: unrestrictedManifest,
      serviceId: "warehouse",
      previousAir: adoptedAir,
    });
    expect(unrestricted.operations.find((op) => op.id === opId)?.state).toBe("review_required");
    expect(
      unrestricted.diagnostics.some(
        (d) =>
          d.code === "approval/digest_mismatch" &&
          d.operationId === opId &&
          d.message.includes("queryPolicy"),
      ),
    ).toBe(true);
  });

  it("warns on legacy approvals without demoting, adopts them via adoptApprovalsInBundle, and preserves old approvals.jsonl", async () => {
    const dir = scratch();
    const legacyAir = await compile({
      spec: SPEC,
      manifest: LEGACY_MANIFEST,
      serviceId: "orders",
    });
    const legacyId = legacyAir.operations.find((op) => op.canonicalName === "get_order")?.id;
    const unapprovedId = legacyAir.operations.find((op) => op.canonicalName === "cancel_order")?.id;
    if (!legacyId || !unapprovedId) throw new Error("missing operations");

    // Legacy approval is never silently demoted, and carries the warning diagnostic.
    expect(legacyAir.operations.find((op) => op.id === legacyId)?.state).toBe("approved");
    expect(legacyAir.operations.find((op) => op.id === legacyId)?.approval).toBeUndefined();
    expect(
      legacyAir.diagnostics.some(
        (d) => d.code === "approval/legacy_missing_digest" && d.operationId === legacyId,
      ),
    ).toBe(true);

    writeBundle(dir, generateBundle(legacyAir));

    // Seed an old schemaVersion: 1 approvals.jsonl line with no operationDigest field.
    const oldLog = `${JSON.stringify({
      schemaVersion: 1,
      recordedAt: "2026-09-20T09:00:00.000Z",
      reviewer: "legacy-reviewer",
      action: "approve_operations",
      subjects: [{ kind: "operation", id: legacyId, from: "review_required", to: "approved" }],
      bundleHash: { before: "a".repeat(64), after: "b".repeat(64) },
    })}\n`;
    const logPath = join(dir, APPROVAL_RECORD_FILE);
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(dir, ".anvil"), { recursive: true });
    writeFileSync(logPath, oldLog, "utf8");

    // Adopting an unapproved operation is refused with typed code.
    let unapprovedErr: unknown;
    try {
      adoptApprovalsInBundle(dir, [unapprovedId]);
    } catch (error) {
      unapprovedErr = error;
    }
    expect(unapprovedErr).toBeInstanceOf(AdoptionError);
    expect((unapprovedErr as AdoptionError).code).toBe("approval/adopt_requires_approved");

    // Adopting the legacy-approved operation stamps its digest and clears the warning.
    const adopted = adoptApprovalsInBundle(dir, [legacyId], {}, { reviewer: "bob" });
    expect(adopted.adopted).toEqual([legacyId]);
    const updatedAir = readBundleAir(dir);
    const adoptedOp = updatedAir.operations.find((op) => op.id === legacyId);
    expect(adoptedOp?.state).toBe("approved");
    expect(adoptedOp?.approval?.digest).toBe(operationDigest(adoptedOp as Operation));
    expect(
      updatedAir.diagnostics.some(
        (d) => d.code === "approval/legacy_missing_digest" && d.operationId === legacyId,
      ),
    ).toBe(false);

    // Both the old schemaVersion: 1 record and the new digest-bearing record parse cleanly.
    const records = readApprovalRecords(dir);
    expect(records).toHaveLength(2);
    expect(records[0]?.subjects[0]?.operationDigest).toBeUndefined();
    expect(records[1]?.subjects[0]?.operationDigest).toBe(adoptedOp?.approval?.digest);

    // Tampering with the operation after adoption causes --adopt to refuse with typed code.
    const tampered = readBundleAir(dir);
    tampered.operations = tampered.operations.map((op) =>
      op.id === legacyId ? { ...op, description: "Tampered description." } : op,
    );
    writeFileSync(join(dir, "air.json"), `${JSON.stringify(tampered, null, 2)}\n`, "utf8");
    const { airToYaml } = await import("@anvil/air");
    writeFileSync(join(dir, "air.yaml"), airToYaml(tampered), "utf8");
    let driftedErr: unknown;
    try {
      adoptApprovalsInBundle(dir, [legacyId]);
    } catch (error) {
      driftedErr = error;
    }
    expect(driftedErr).toBeInstanceOf(AdoptionError);
    expect((driftedErr as AdoptionError).code).toBe("approval/adopt_digest_drifted");
  });
});
