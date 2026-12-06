import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APPROVAL_RECORD_FILE } from "@anvil/air";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendApprovalRecord,
  buildApprovalRecord,
  readApprovalLog,
  readApprovalRecords,
  stageApprovalRecord,
} from "./approval-record.js";

const dirs: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "anvil-approval-durable-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

function sampleRecord(id: string) {
  return buildApprovalRecord(
    {
      action: "approve_operations",
      reviewer: "ana",
      subjects: [{ kind: "operation", id, from: "review_required", to: "approved" }],
    },
    {
      bundleHash: { before: "a".repeat(64), after: "b".repeat(64) },
      now: () => new Date("2026-12-06T00:00:00.000Z"),
    },
  );
}

describe("durable approval log", () => {
  it("appends records cleanly and stages prior records atomically", () => {
    const bundleDir = scratch();
    const stageDir = scratch();
    const r1 = sampleRecord("svc.op.one");
    const r2 = sampleRecord("svc.op.two");

    appendApprovalRecord(bundleDir, r1);
    stageApprovalRecord(bundleDir, stageDir, r2);

    const logResult = readApprovalLog(stageDir);
    expect(logResult.status).toBe("ok");
    expect(logResult.records.map((r) => r.subjects[0])).toEqual([
      { kind: "operation", id: "svc.op.one", from: "review_required", to: "approved" },
      { kind: "operation", id: "svc.op.two", from: "review_required", to: "approved" },
    ]);
    expect(readApprovalRecords(stageDir)).toHaveLength(2);
    expect(existsSync(join(stageDir, ".anvil"))).toBe(true);
  });

  it("reports a torn final line via readApprovalLog and refuses to silently drop or bury it", () => {
    const bundleDir = scratch();
    const stageDir = scratch();
    const r1 = sampleRecord("svc.op.one");
    appendApprovalRecord(bundleDir, r1);

    // Simulate a crash mid-append leaving an unterminated partial line.
    const logPath = join(bundleDir, APPROVAL_RECORD_FILE);
    mkdirSync(join(bundleDir, ".anvil"), { recursive: true });
    writeFileSync(logPath, '{"schemaVersion":1,"recordedAt":"2026-', { flag: "a" });

    const recovered = readApprovalLog(bundleDir);
    expect(recovered.status).toBe("torn_final_line");
    expect(recovered.records).toHaveLength(1);
    if (recovered.status === "torn_final_line") {
      expect(recovered.tornFinalLine.lineNumber).toBe(2);
      expect(recovered.tornFinalLine.raw).toBe('{"schemaVersion":1,"recordedAt":"2026-');
    }

    expect(() => readApprovalRecords(bundleDir)).toThrow(/torn final line/);
    expect(() => stageApprovalRecord(bundleDir, stageDir, sampleRecord("svc.op.two"))).toThrow(
      /torn final line/,
    );
  });

  it("treats a malformed interior approval line as a hard error even when later lines exist", () => {
    const bundleDir = scratch();
    const logPath = join(bundleDir, APPROVAL_RECORD_FILE);
    mkdirSync(join(bundleDir, ".anvil"), { recursive: true });
    writeFileSync(
      logPath,
      `${JSON.stringify(sampleRecord("svc.op.one"))}\n{corrupt-interior}\n${JSON.stringify(sampleRecord("svc.op.two"))}\n`,
      "utf8",
    );

    expect(() => readApprovalLog(bundleDir)).toThrow(/approvals\.jsonl:2 is not valid JSON/);
    expect(() => readApprovalRecords(bundleDir)).toThrow(/approvals\.jsonl:2 is not valid JSON/);
    expect(readFileSync(logPath, "utf8")).toContain("corrupt-interior");
  });
});
