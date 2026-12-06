import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const helperUrl = pathToFileURL(join(root, "apps/docs/scripts/lib/mutant-counts.mjs")).href;

function runCheck(markdown: string, expectedCount: number): string[] {
  const script = `
    import { checkMutantCountsInMarkdown } from ${JSON.stringify(helperUrl)};
    const result = checkMutantCountsInMarkdown(${JSON.stringify(markdown)}, "sample.md", ${expectedCount});
    process.stdout.write(JSON.stringify(result));
  `;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
  });
  return JSON.parse(out) as string[];
}

function readRosterCountFromAppsDocsCwd(): number {
  const script = `
    import { loadMutantRosterCount } from ${JSON.stringify(helperUrl)};
    import { resolve } from "node:path";
    process.stdout.write(String(loadMutantRosterCount(resolve(process.cwd(), "..", ".."))));
  `;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: join(root, "apps", "docs"),
    encoding: "utf8",
  });
  return Number.parseInt(out, 10);
}

describe("documentation mutant-count checker", () => {
  it("flags stale digit and spelled-out mutant counts up to one hundred outside dated blocks", () => {
    const failures = runCheck(
      [
        "The roster has 18 mutants today.",
        "Another paragraph says Twenty-two mutants and four mutants.",
        "One hundred mutants and ninety nine mutants also count.",
      ].join("\n"),
      237,
    );
    expect(failures).toHaveLength(5);
    expect(failures[0]).toContain("18 mutants");
    expect(failures[1]).toContain("Twenty-two mutants");
    expect(failures[2]).toContain("four mutants");
    expect(failures[3]).toContain("One hundred mutants");
    expect(failures[4]).toContain("ninety nine mutants");
  });

  it("allows matching counts, singular prose, code blocks, and dated historical blocks", () => {
    const failures = runCheck(
      [
        "Current roster: 237 mutants.",
        "One mutant initially survived before quoting was fixed.",
        "```md",
        "Example with 12 mutants inside a code fence.",
        "```",
        "Inline `18 mutants` example.",
        "<!-- dated: 2026-09-20 -->",
        "Historically there were 18 mutants and Twenty-two mutants.",
        "<!-- /dated -->",
      ].join("\n"),
      237,
    );
    expect(failures).toEqual([]);
  });

  it("rejects malformed or unclosed dated markers", () => {
    const unclosed = runCheck("<!-- dated: 2026-09-20 -->\n18 mutants\n", 237);
    expect(unclosed.some((msg) => msg.includes("unclosed <!-- dated -->"))).toBe(true);

    const invalidDate = runCheck("<!-- dated: 2026-02-30 -->\n18 mutants\n<!-- /dated -->\n", 237);
    expect(invalidDate.some((msg) => msg.includes("invalid dated marker"))).toBe(true);
  });

  it("resolves tools/mutation/mutants.json from repository root even when invoked from apps/docs", () => {
    const count = readRosterCountFromAppsDocsCwd();
    expect(count).toBeGreaterThan(200);
  });
});
