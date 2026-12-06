import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type WaitUntilOptions, waitUntil } from "@anvil/test-support";
import { describe, expect, it } from "vitest";

/**
 * Test-hygiene ratchet across `.test.ts` and `.test.tsx` files.
 *
 * Modeled on the module-size ratchet in `boundaries.test.ts`:
 *  - Every existing file with fixed sleeps or fixed non-zero `.listen(...)`
 *    ports is recorded in `docs/architecture/test-hygiene-baseline.json`.
 *  - No recorded count may rise, and no unrecorded test file may appear with
 *    a non-zero count.
 *  - When counts drop (or drop to zero), lower or remove the entry in the
 *    baseline JSON in the same change so improvements are banked.
 */

const root = fileURLToPath(new URL("../../../", import.meta.url));
const BASELINE_PATH = "docs/architecture/test-hygiene-baseline.json";
const SKIP_DIRS = new Set(["node_modules", "dist", ".git", ".turbo", ".astro"]);

/**
 * Documented regex sources enforced against `.test.ts` / `.test.tsx` files:
 *  - `fixedSleeps`: detects `setTimeout` invocations, `sleep`/`delay`/`pause`
 *    helper calls, and Node `node:timers` promises imports.
 *  - `fixedPortListens`: detects `.listen` calls with a non-zero literal port
 *    or `{ port: <non-zero> }`, while allowing port `0`, omitted ports,
 *    variables, and socket paths.
 */
const DOCUMENTED_PATTERNS = {
  fixedSleeps: "\\bsetTimeout\\s*\\(|\\b(?:sleep|delay|pause)\\s*\\(|timers\\/promises",
  fixedPortListens: "\\.listen\\s*\\(\\s*(?:\\{\\s*[^}]*\\bport\\s*:\\s*)?['\"]?[1-9]\\d*\\b",
} as const;

interface HygieneCounts {
  fixedSleeps: number;
  fixedPortListens: number;
}

interface TestHygieneBaseline {
  patterns: {
    fixedSleeps: string;
    fixedPortListens: string;
  };
  files: Record<string, HygieneCounts>;
}

function collectTestFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string, relPrefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.name.endsWith(".test.ts") || entry.name.endsWith(".test.tsx")) {
        out.push(rel);
      }
    }
  };
  walk(dir, "");
  return out.sort();
}

function countPatternMatches(source: string, pattern: string): number {
  return (source.match(new RegExp(pattern, "g")) ?? []).length;
}

function measureFileHygiene(source: string): HygieneCounts {
  return {
    fixedSleeps: countPatternMatches(source, DOCUMENTED_PATTERNS.fixedSleeps),
    fixedPortListens: countPatternMatches(source, DOCUMENTED_PATTERNS.fixedPortListens),
  };
}

interface RatchetReport {
  grown: string[];
  introduced: string[];
  unbanked: string[];
  stale: string[];
}

function evaluateTestHygiene(
  baseline: Record<string, HygieneCounts>,
  measured: Map<string, HygieneCounts>,
): RatchetReport {
  const grown: string[] = [];
  const unbanked: string[] = [];
  const stale: string[] = [];

  for (const [path, was] of Object.entries(baseline)) {
    const now = measured.get(path);
    if (!now) {
      stale.push(path);
      continue;
    }
    if (now.fixedSleeps > was.fixedSleeps) {
      grown.push(`${path} [fixedSleeps]: ${was.fixedSleeps} -> ${now.fixedSleeps}`);
    }
    if (now.fixedPortListens > was.fixedPortListens) {
      grown.push(`${path} [fixedPortListens]: ${was.fixedPortListens} -> ${now.fixedPortListens}`);
    }
    if (now.fixedSleeps < was.fixedSleeps) {
      unbanked.push(`${path} [fixedSleeps]: recorded ${was.fixedSleeps}, now ${now.fixedSleeps}`);
    }
    if (now.fixedPortListens < was.fixedPortListens) {
      unbanked.push(
        `${path} [fixedPortListens]: recorded ${was.fixedPortListens}, now ${now.fixedPortListens}`,
      );
    }
  }

  const introduced: string[] = [];
  for (const [path, now] of [...measured.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (baseline[path]) continue;
    if (now.fixedSleeps > 0 || now.fixedPortListens > 0) {
      introduced.push(
        `${path} (fixedSleeps=${now.fixedSleeps}, fixedPortListens=${now.fixedPortListens})`,
      );
    }
  }

  return { grown, introduced, unbanked, stale };
}

describe("test-hygiene ratchet", () => {
  const baseline: TestHygieneBaseline = JSON.parse(readFileSync(join(root, BASELINE_PATH), "utf8"));
  const testFiles = collectTestFiles(root);
  const measured = new Map<string, HygieneCounts>();
  for (const rel of testFiles) {
    measured.set(rel, measureFileHygiene(readFileSync(join(root, rel), "utf8")));
  }
  const report = evaluateTestHygiene(baseline.files, measured);

  it("documents the exact regexes enforced by the suite", () => {
    expect(baseline.patterns).toEqual(DOCUMENTED_PATTERNS);
  });

  it("no recorded test file increased its fixed-sleep or fixed-port count", () => {
    expect(
      report.grown,
      "Use `waitUntil` from `@anvil/test-support` (or event-driven waits) and ephemeral ports " +
        "(`.listen(0)` or `.listen()`) instead of adding fixed sleeps or fixed ports.",
    ).toEqual([]);
  });

  it("no unrecorded test file introduces fixed sleeps or fixed-port listeners", () => {
    expect(
      report.introduced,
      "New test files must use `waitUntil` from `@anvil/test-support` and ephemeral `.listen(0)` ports.",
    ).toEqual([]);
  });

  it("banks reductions and prunes cleaned or removed files from the baseline", () => {
    expect(
      report.unbanked,
      `Lower these numbers (or delete clean entries) in ${BASELINE_PATH} so the ratchet only falls.`,
    ).toEqual([]);
    expect(report.stale, `Remove deleted or renamed test files from ${BASELINE_PATH}.`).toEqual([]);
  });
});

describe("test-hygiene ratchet logic", () => {
  it("flags fixed-sleep and fixed-port regressions while permitting ephemeral listeners", () => {
    const clean = [
      'import { waitUntil } from "@anvil/test-support";',
      "server.listen(0);",
      "server.listen();",
      "server.listen(port);",
    ].join("\n");
    expect(measureFileHygiene(clean)).toEqual({ fixedSleeps: 0, fixedPortListens: 0 });

    const noisySleep = [
      "await new Promise((r) => set" + "Timeout(r, 25));",
      "await sle" + "ep(10);",
      'import { setTimeout as wait } from "node:tim' + 'ers/promises";',
    ].join("\n");
    expect(measureFileHygiene(noisySleep).fixedSleeps).toBe(3);

    const fixedPort = [
      "server.list" + "en(8080);",
      "server.list" + 'en(8443, "127.0.0.1");',
      "server.list" + "en({ host: '127.0.0.1', port: 9000 });",
    ].join("\n");
    expect(measureFileHygiene(fixedPort).fixedPortListens).toBe(3);

    const fakeBaseline = {
      "a.test.ts": { fixedSleeps: 1, fixedPortListens: 0 },
      "removed.test.ts": { fixedSleeps: 1, fixedPortListens: 0 },
    };
    const fakeMeasured = new Map<string, HygieneCounts>([
      ["a.test.ts", { fixedSleeps: 2, fixedPortListens: 1 }],
      ["new.test.ts", { fixedSleeps: 1, fixedPortListens: 0 }],
    ]);
    const evaluated = evaluateTestHygiene(fakeBaseline, fakeMeasured);
    expect(evaluated.grown).toEqual([
      "a.test.ts [fixedSleeps]: 1 -> 2",
      "a.test.ts [fixedPortListens]: 0 -> 1",
    ]);
    expect(evaluated.introduced).toEqual(["new.test.ts (fixedSleeps=1, fixedPortListens=0)"]);
    expect(evaluated.stale).toEqual(["removed.test.ts"]);
  });

  it("imports and runs waitUntil from @anvil/test-support across packages", async () => {
    let ticks = 0;
    const options: WaitUntilOptions = { timeoutMs: 2_000, intervalMs: 1 };
    await expect(
      waitUntil(() => {
        ticks += 1;
        return ticks >= 2;
      }, options),
    ).resolves.toBe(true);
  });
});
