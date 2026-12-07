import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AirDocument, loadAirDocument } from "@anvil/air";
import { afterEach, describe, expect, it } from "vitest";
import { buildRefinementPlan } from "../plan.js";
import { targetKey } from "../target.js";
import { readInvestigation } from "./executor.js";
import { openCase } from "./materialize.js";
import { CASE_AUX, CASE_FILES } from "./model.js";
import {
  CaseStoreCorruptError,
  loadCaseDocument,
  loadTask,
  readJson,
  readOptionalJson,
  resumeCase,
  writeJson,
} from "./store.js";

const dirs: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "anvil-case-store-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

function sampleAir(): AirDocument {
  return loadAirDocument({
    service: {
      id: "payments",
      displayName: "Payments",
      version: "2026-07-10",
      source: { kind: "openapi", uri: "./payments.openapi.yaml" },
    },
    operations: [
      {
        id: "payments.refunds.create",
        canonicalName: "create_refund",
        displayName: "Create refund",
        description: "Create a refund.",
        sourceRef: { kind: "openapi", path: "/refunds", method: "post" },
        effect: { kind: "mutation", action: "create", risk: "financial", reversible: false },
        input: {
          params: [{ name: "paymentId", in: "path", required: true, schema: { type: "string" } }],
          body: {
            projection: "fields",
            fields: [{ name: "reason", required: true, schema: { type: "string" } }],
          },
        },
        errors: [{ code: "conflict" }],
        idempotency: { mode: "required", mechanism: "header", header: "Idempotency-Key" },
        retries: { mode: "safe" },
        confirmation: { required: true },
        auth: { type: "api_key" },
        cli: { command: "payments refunds create" },
        mcp: { toolName: "payments_create_refund" },
        skill: { intentExamples: ["Refund a payment."] },
      },
    ],
  });
}

describe("refinement case store durability and typed corrupt errors", () => {
  it("writes atomically without leaving temp siblings behind", () => {
    const dir = scratch();
    writeJson(dir, "nested/data.json", { v: 1 });
    writeJson(dir, "nested/data.json", { v: 2 });

    expect(readJson<{ v: number }>(dir, "nested/data.json")).toEqual({ v: 2 });
    expect(readdirSync(join(dir, "nested"))).toEqual(["data.json"]);
  });

  it("throws CaseStoreCorruptError with registered code on corrupt JSON in readJson and readOptionalJson", () => {
    const dir = scratch();
    expect(readOptionalJson(dir, "missing.json")).toBeUndefined();

    writeFileSync(join(dir, "broken.json"), "{truncated", "utf8");
    let caught: unknown;
    try {
      readJson(dir, "broken.json");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CaseStoreCorruptError);
    expect((caught as CaseStoreCorruptError).code).toBe("refinement/case_corrupt");
    expect((caught as CaseStoreCorruptError).reason).toBe("invalid_json");

    expect(() => readOptionalJson(dir, "broken.json")).toThrow(CaseStoreCorruptError);
  });

  it("throws CaseStoreCorruptError on truncated or schema-invalid case.json", () => {
    const root = scratch();
    const air = sampleAir();
    const plan = buildRefinementPlan(air);
    const deficiency = plan.deficiencies.find(
      (d) =>
        d.code === "missing_field_description" && targetKey(d.target).endsWith("input.body.reason"),
    );
    if (!deficiency) throw new Error("expected missing_field_description deficiency");

    const opened = openCase(air, deficiency, { root });
    expect(loadCaseDocument(opened.dir).version).toBe(1);

    const originalCaseJson = readFileSync(join(opened.dir, CASE_FILES.doc), "utf8");

    // Schema-invalid JSON object
    writeFileSync(join(opened.dir, CASE_FILES.doc), '{"version":999}\n', "utf8");
    let schemaErr: unknown;
    try {
      loadTask(opened.dir);
    } catch (error) {
      schemaErr = error;
    }
    expect(schemaErr).toBeInstanceOf(CaseStoreCorruptError);
    expect((schemaErr as CaseStoreCorruptError).code).toBe("refinement/case_corrupt");
    expect((schemaErr as CaseStoreCorruptError).reason).toBe("invalid_schema");
    expect(() => resumeCase(opened.dir)).toThrow(CaseStoreCorruptError);

    // Truncated JSON
    writeFileSync(join(opened.dir, CASE_FILES.doc), originalCaseJson.slice(0, 20), "utf8");
    let jsonErr: unknown;
    try {
      loadCaseDocument(opened.dir);
    } catch (error) {
      jsonErr = error;
    }
    expect(jsonErr).toBeInstanceOf(CaseStoreCorruptError);
    expect((jsonErr as CaseStoreCorruptError).code).toBe("refinement/case_corrupt");
    expect((jsonErr as CaseStoreCorruptError).reason).toBe("invalid_json");

    // Corrupt auxiliary JSON read through readInvestigation
    writeFileSync(join(opened.dir, CASE_FILES.doc), originalCaseJson, "utf8");
    writeJson(opened.dir, CASE_AUX.result, { status: "supported" });
    writeFileSync(join(opened.dir, CASE_AUX.result), '{"status":', "utf8");
    expect(() => readInvestigation(opened.dir)).toThrow(CaseStoreCorruptError);
  });
});
