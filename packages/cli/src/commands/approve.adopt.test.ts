import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAirDocument, type Operation, operationDigest } from "@anvil/air";
import { compile } from "@anvil/compiler";
import { generateBundle, readApprovalRecords, writeBundle } from "@anvil/generators";
import { afterEach, describe, expect, it } from "vitest";
import { runAnvilCli } from "../anvil-cli.js";
import type { CliIO } from "../io.js";

const SPEC = `openapi: 3.0.3
info: { title: Widgets, version: 1.0.0 }
servers:
  - url: https://widgets.example.test
paths:
  /widgets:
    get:
      operationId: listWidgets
      description: List widgets.
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  items: { type: array, items: { type: string } }
`;

const MANIFEST = `operations:
  listWidgets:
    state: approved
`;

const dirs: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "anvil-cli-adopt-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

function captureIO(): { io: CliIO; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { out: (line) => out.push(line), err: (line) => err.push(line) },
    out,
    err,
  };
}

describe("anvil approve --adopt", () => {
  it("supports --dry-run and stamps operation_digest v1 onto legacy-approved operations via CLI", async () => {
    const dir = scratch();
    const air = await compile({ spec: SPEC, manifest: MANIFEST, serviceId: "widgets" });
    writeBundle(dir, generateBundle(air));
    const opId = air.operations[0]?.id as string;

    // Dry run writes nothing.
    const dry = captureIO();
    expect(await runAnvilCli(["approve", "--adopt", "--dry-run", dir, opId], { io: dry.io })).toBe(
      0,
    );
    expect(dry.out.join("\n")).toContain("Dry run");
    expect(
      loadAirDocument(JSON.parse(readFileSync(join(dir, "air.json"), "utf8"))).operations[0]
        ?.approval,
    ).toBeUndefined();

    // Real --adopt stamps the digest and records it in approvals.jsonl.
    const real = captureIO();
    expect(
      await runAnvilCli(["approve", "--adopt", "--reviewer", "carol", dir, opId], { io: real.io }),
    ).toBe(0);
    expect(real.out.join("\n")).toContain("Adopted operation_digest v1");

    const updated = loadAirDocument(JSON.parse(readFileSync(join(dir, "air.json"), "utf8")));
    const adoptedOp = updated.operations[0] as Operation;
    expect(adoptedOp.approval?.digest).toBe(operationDigest(adoptedOp));
    expect(updated.diagnostics.some((d) => d.code === "approval/legacy_missing_digest")).toBe(
      false,
    );

    const records = readApprovalRecords(dir);
    expect(records).toHaveLength(1);
    expect(records[0]?.reviewer).toBe("carol");
    expect(records[0]?.subjects[0]?.operationDigest).toBe(operationDigest(adoptedOp));
  });

  it("rejects combining --adopt with --profile or omitting operation ids", async () => {
    const dir = scratch();
    const conflict = captureIO();
    expect(await runAnvilCli(["approve", "--adopt", "--profile", dir], { io: conflict.io })).toBe(
      1,
    );
    expect(conflict.err.join("\n")).toContain("either --adopt or --profile");

    const missing = captureIO();
    expect(await runAnvilCli(["approve", "--adopt", dir], { io: missing.io })).toBe(1);
    expect(missing.err.join("\n")).toContain("--adopt requires");
  });
});
