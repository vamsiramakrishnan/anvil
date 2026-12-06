import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fileAuditSink } from "./audit.js";
import { JsonlRecordSpool } from "./observability.js";

const dirs: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "anvil-runtime-durable-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

describe("best-effort durable audit and spool sinks", () => {
  it("writes complete JSONL lines via appendDurable and degrades without throwing if removed mid-flight", () => {
    const dir = scratch();
    const spoolDir = join(dir, "spool");
    const spool = new JsonlRecordSpool(spoolDir);
    spool.onRecord({
      traceId: "trace-1",
      operationId: "svc.op",
      effect: "read",
      outcome: "success",
      latencyMs: 5,
      retryCount: 0,
      idempotencyKeyPresent: false,
      principalId: "anonymous",
      requestBytes: 10,
      responseBytes: 20,
      policyDecisions: [],
      confirmationRequired: false,
      confirmed: false,
    });
    expect(spool.count).toBe(1);
    const files = readdirSync(spoolDir);
    expect(files).toHaveLength(1);
    expect(
      readFileSync(join(spoolDir, files[0] as string), "utf8")
        .trim()
        .split("\n"),
    ).toHaveLength(1);

    // Removing the spool directory mid-flight degrades cleanly without throwing.
    rmSync(spoolDir, { recursive: true, force: true });
    expect(() =>
      spool.onRecord({
        traceId: "trace-2",
        operationId: "svc.op",
        effect: "read",
        outcome: "success",
        latencyMs: 5,
        retryCount: 0,
        idempotencyKeyPresent: false,
        principalId: "anonymous",
        requestBytes: 10,
        responseBytes: 20,
        policyDecisions: [],
        confirmationRequired: false,
        confirmed: false,
      }),
    ).not.toThrow();
    expect(spool.count).toBe(1);

    const errors: string[] = [];
    const auditFile = join(dir, "audit.jsonl");
    const sink = fileAuditSink(auditFile, (m) => errors.push(m));
    sink({
      time: "2026-12-06T00:00:00.000Z",
      sub: "u1",
      by_tenant: null,
      by_branch: null,
      by_turn: null,
      by_manifest: null,
      connector: null,
      account: null,
      operation: "svc.op",
      decision: "allowed",
      grant: null,
      upstream_status: 200,
      latency_ms: 4,
      input_sha256: "sha256:00",
      error_code: null,
      rule: null,
      dry_run: false,
      trace_id: "trace-1",
      effect_class: "read",
      ledger_id: null,
      staged_for: null,
    });
    expect(errors).toEqual([]);
    expect(JSON.parse(readFileSync(auditFile, "utf8"))).toMatchObject({ operation: "svc.op" });
  });
});
