import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const scriptPath = join(root, "scripts", "lint-writing-style.mjs");

const dirs: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "anvil-prose-lint-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

function runScript(args: string[], cwd = root): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    return {
      status: err.status ?? 1,
      stdout: String(err.stdout ?? ""),
      stderr: String(err.stderr ?? ""),
    };
  }
}

describe("lint-writing-style prose ratchet", () => {
  it("passes on the repository baseline", () => {
    const result = runScript([]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Prose lint passed");
  });

  it("fails when any rule count rises above baseline and refuses --update on regression", () => {
    const dir = scratch();
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(join(dir, "docs", "note.md"), "Clean note — one dash.\n", "utf8");
    const baselinePath = join(dir, "baseline.json");
    const initial = {
      $comment: ["test baseline"],
      total: 1,
      rules: {
        "em-dash": 1,
      },
    };
    writeFileSync(baselinePath, `${JSON.stringify(initial, null, 2)}\n`, "utf8");

    expect(
      runScript(["--root", dir, "--baseline", "baseline.json", "--target", "docs"]).status,
    ).toBe(0);

    // Introduce a new em-dash regression.
    writeFileSync(
      join(dir, "docs", "note.md"),
      "Clean note — one dash.\nSecond line — another dash.\n",
      "utf8",
    );
    const regressed = runScript(["--root", dir, "--baseline", "baseline.json", "--target", "docs"]);
    expect(regressed.status).toBe(1);
    expect(regressed.stderr).toContain("em-dash: 1 -> 2 (+1)");

    // --update must refuse to raise the baseline.
    const refusedUpdate = runScript([
      "--root",
      dir,
      "--baseline",
      "baseline.json",
      "--target",
      "docs",
      "--update",
    ]);
    expect(refusedUpdate.status).toBe(1);
    expect(refusedUpdate.stderr).toContain("Refusing --update");
    expect(JSON.parse(readFileSync(baselinePath, "utf8"))).toEqual(initial);
  });

  it("lowers baseline counts with --update when findings are removed", () => {
    const dir = scratch();
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(join(dir, "docs", "note.md"), "Clean prose with no dashes.\n", "utf8");
    const baselinePath = join(dir, "baseline.json");
    writeFileSync(
      baselinePath,
      `${JSON.stringify({ $comment: ["test"], total: 2, rules: { "em-dash": 2 } }, null, 2)}\n`,
      "utf8",
    );

    const updated = runScript([
      "--root",
      dir,
      "--baseline",
      "baseline.json",
      "--target",
      "docs",
      "--update",
    ]);
    expect(updated.status).toBe(0);
    expect(updated.stdout).toContain("em-dash: 2 -> 0");
    const written = JSON.parse(readFileSync(baselinePath, "utf8")) as {
      total: number;
      rules: Record<string, number>;
    };
    expect(written.total).toBe(0);
    expect(written.rules["em-dash"]).toBe(0);
  });
});
