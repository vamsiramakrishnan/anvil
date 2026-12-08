#!/usr/bin/env node
// Mutation gate. Deletes one safety control at a time and requires the declared
// tests to notice.
//
//   node tools/mutation/run.mjs                     all mutants
//   node tools/mutation/run.mjs --filter import-    ids containing a substring
//   node tools/mutation/run.mjs --shard 2/4         the 2nd of 4 slices, dealt by test set
//   node tools/mutation/run.mjs --list              print the roster, run nothing
//
// A mutant "dies" when its tests fail while it is applied. A mutant that
// survives means the control it deletes is either decorative or untested.
//
// Three things can make a mutation run report success without having tested
// anything, and each has an explicit check here rather than a hope:
//
//   1. The patch never applied. `find` must match exactly once — zero matches
//      (the source moved on) and two matches (ambiguous site) are both errors,
//      not silent skips. This is not hypothetical: a hand-run mutant in this
//      repo once looked like it survived because the shell had expanded `$1`
//      out of the search string, so the file was never edited.
//   2. The tests were already red. Every distinct test set is run once clean
//      first and must pass; against a red baseline every mutant "dies" for
//      free.
//   3. The tests never ran. A vitest invocation that collects zero tests is
//      failure, not a pass — a renamed or deleted test file would otherwise
//      read as a killed mutant.
//
// Working-tree safety: mutants are applied to real files, so the original
// bytes are restored in a `finally` and again on SIGINT/SIGTERM. Nothing is
// written unless the file is clean in git, so an interrupted run cannot eat
// uncommitted work.

import { spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createVitest } from "vitest/node";
import { resolveMutationImpact } from "./impact.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const MUTANTS_PATH = join(HERE, "mutants.json");
const VITEST = join(ROOT, "node_modules", ".bin", "vitest");
// Generous against a contended CI runner (the slowest set here is ~30s), and
// tight enough that the one mutant that hangs rather than fails costs three
// minutes instead of the whole job. `--timeout <seconds>` overrides it.
const DEFAULT_TIMEOUT_MS = 180_000;

let runCounter = 0; // keeps each run's json report path distinct

function parseArgs(argv) {
  const args = { filter: null, list: false, timeoutMs: DEFAULT_TIMEOUT_MS, shard: null, changedBase: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--filter") args.filter = argv[++i];
    else if (a === "--list") args.list = true;
    else if (a === "--timeout") args.timeoutMs = Number(argv[++i]) * 1000;
    else if (a === "--shard") args.shard = parseShard(argv[++i]);
    else if (a === "--changed-base") args.changedBase = argv[++i];
    else throw new Error(`unknown flag: ${a}`);
  }
  return args;
}

// Measured CI baseline/mutant costs (seconds) for heavy test sets so shards
// balance wall-clock work rather than raw mutant counts.
const SET_WEIGHTS = {
  "packages/generators/src/sdk-compile.test.ts": 32,
  "tools/corpus/refine-loop.test.ts": 21,
  "packages/generators/src/sdk-graphql.test.ts": 16,
  "packages/cli/src/wso2-apictl.bugbash.test.ts": 12,
};

function mutantCost(mutant) {
  if (typeof mutant.timeoutSeconds === "number") return mutant.timeoutSeconds;
  return SET_WEIGHTS[mutant.tests.join(" ")] ?? 4;
}

// `--shard N/M` gives this runner the Nth of M slices of the roster, so M
// runners can split the gate and the slices together cover the roster exactly
// once. Mutants are dealt by test set, not one by one: every mutant of a set
// lands on the same shard. Sets go heaviest estimated duration first to the
// shard holding the lowest cumulative cost, which keeps all shards balanced.
function parseShard(value) {
  const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(value ?? "");
  if (!m) throw new Error(`--shard wants N/M with 1 <= N <= M, got: ${value}`);
  const index = Number(m[1]);
  const total = Number(m[2]);
  if (index > total) throw new Error(`--shard ${value}: N must not exceed M`);
  return { index, total };
}

function shardOf(list, shard) {
  if (!shard) return list;
  const sets = new Map();
  list.forEach((m, i) => {
    const key = m.tests.join(" ");
    if (!sets.has(key)) sets.set(key, { indices: [], cost: 0 });
    const entry = sets.get(key);
    entry.indices.push(i);
    entry.cost += mutantCost(m);
  });
  // Heaviest test-set group first; ties keep roster order, so the deal is deterministic.
  const groups = [...sets.values()].sort((a, b) => b.cost - a.cost || a.indices[0] - b.indices[0]);
  const load = new Array(shard.total).fill(0);
  const owner = new Array(list.length);
  for (const group of groups) {
    let lightest = 0;
    for (let s = 1; s < shard.total; s++) if (load[s] < load[lightest]) lightest = s;
    for (const i of group.indices) owner[i] = lightest;
    load[lightest] += group.cost;
  }
  return list.filter((_, i) => owner[i] === shard.index - 1);
}

function countOccurrences(haystack, needle) {
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return count;
    count++;
    from = at + needle.length;
  }
}

function gitIsClean(file) {
  const res = spawnSync("git", ["status", "--porcelain", "--", file], { cwd: ROOT, encoding: "utf8" });
  if (res.status !== 0) throw new Error(`git status failed for ${file}: ${res.stderr}`);
  return res.stdout.trim() === "";
}

// Runs vitest in its own process group and kills the group on timeout.
//
// A deleted control can hang rather than fail, and one here does: without the
// `isFile()` check, readFileSync on a FIFO blocks forever. Vitest's own
// testTimeout cannot save us — it is a timer on the event loop, and a blocking
// sync call never yields to it — so the worker sits in the read while the
// harness waits. Killing the direct child is not enough either: a fork-pool
// worker blocked in a syscall will not notice its IPC channel closing. Hence
// `detached` for a fresh process group and `kill(-pid)` to take the group with
// it. Spawning the vitest binary directly rather than through `npx` keeps that
// group small.
//
// How many tests ran is read from vitest's json reporter, not from its printed
// summary. Scraping the summary is what the first version did, and it broke the
// first time it met a runner that colorises: `Tests  21 passed` arrives as
// `Tests \x1b[22m \x1b[1m\x1b[32m21 passed`, no `\s+\d+` to match, and the gate
// reported "collected no tests" for five green baselines. It failed closed, so
// the cost was a red build rather than a fake pass — but a gate whose whole
// purpose is to distrust self-reported success has no business reading a human
// display. `numTotalTests` is a contract; the summary line is a rendering.
function runTests(testFiles, timeoutMs, { bail = false } = {}) {
  return new Promise((resolve) => {
    const reportPath = join(
      tmpdir(),
      `anvil-mutation-${process.pid}-${runCounter++}.json`,
    );
    const vitestArgs = [
      "run",
      "--root",
      ".",
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${reportPath}`,
    ];
    if (bail) vitestArgs.push("--bail=1");
    vitestArgs.push(...testFiles);
    const child = spawn(
      VITEST,
      vitestArgs,
      {
        cwd: ROOT,
        env: { ...process.env, CI: "1" },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    child.stdout.on("data", (d) => {
      output += d;
    });
    child.stderr.on("data", (d) => {
      output += d;
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutMs);

    child.on("close", (code) => {
      clearTimeout(timer);
      // No report file means vitest never got as far as running anything —
      // "No test files found", a config error, or the SIGKILL above. Zero
      // collected tests means the files exist but define none. Neither may be
      // counted as a kill.
      let collected = 0;
      let testResults = [];
      try {
        const report = JSON.parse(readFileSync(reportPath, "utf8"));
        collected = report.numTotalTests ?? 0;
        if (Array.isArray(report.testResults)) testResults = report.testResults;
      } catch {
        collected = 0;
      }
      rmSync(reportPath, { force: true });
      resolve({ ok: !timedOut && code === 0, collected, testResults, timedOut, output });
    });
  });
}

function canRunInProcess(mutant) {
  return typeof mutant.timeoutSeconds !== "number" && mutant.file.endsWith(".ts");
}

function invalidateInProcess(v, absPath) {
  const norm = absPath.replace(/\\/g, "/");
  v.invalidateFile(norm);
  v.watcher?.invalidates?.add(norm);
}

async function runInProcess(v, testFiles, timeoutMs) {
  v.state.filesMap.clear();
  v.state.idMap.clear();
  v.state.clearErrors();

  const specs = await v.getRelevantTestSpecifications(testFiles);
  if (specs.length === 0) return { fallback: true, reason: "no specs resolved" };
  const targetIds = new Set(specs.map((s) => s.moduleId));

  let timer = null;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
  });

  try {
    const race = await Promise.race([
      v.runTestSpecifications(specs, false).then((res) => ({ timedOut: false, res })),
      timeoutPromise,
    ]);
    if (race.timedOut) {
      v.cancelCurrentRun?.("timeout");
      return { fallback: true, timedOut: true, reason: "in-process timeout" };
    }

    const { res } = race;
    const modules = (res.testModules ?? []).filter((m) => m && targetIds.has(m.moduleId));
    if (modules.length === 0) return { fallback: true, reason: "no target modules reported" };

    let collected = 0;
    let failed = Array.isArray(res.unhandledErrors) && res.unhandledErrors.length > 0;
    for (const mod of modules) {
      if (typeof mod.state === "function" && mod.state() === "failed") failed = true;
      const tests = mod.children?.allTests ? [...mod.children.allTests()] : [];
      collected += tests.length;
      for (const t of tests) {
        if (typeof t.result === "function" && t.result()?.state === "failed") failed = true;
      }
    }

    if (collected === 0) return { fallback: true, reason: "collected 0" };
    // Fail-closed: any apparent survivor must be confirmed by a fresh detached subprocess.
    if (!failed) return { fallback: true, reason: "verify survivor in subprocess" };
    return { ok: false, collected, timedOut: false, fallback: false };
  } catch (err) {
    return { fallback: true, reason: err instanceof Error ? err.message : String(err) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function tail(output, lines = 25) {
  return output.trimEnd().split("\n").slice(-lines).join("\n");
}

const args = parseArgs(process.argv.slice(2));
const spec = JSON.parse(readFileSync(MUTANTS_PATH, "utf8"));
const all = spec.mutants;
const matching = args.filter ? all.filter((m) => m.id.includes(args.filter)) : all;
const impact = args.changedBase
  ? resolveMutationImpact({ mutants: matching, baseRef: args.changedBase, rootDir: ROOT })
  : { mode: "full", reason: null, mutants: matching };
if (args.changedBase) {
  console.log(
    `Impact map (${impact.mode}): ${impact.mutants.length}/${matching.length} mutants selected${impact.reason ? ` (${impact.reason})` : ""}.`,
  );
}
const selected = impact.mutants;
if (selected.length === 0 && args.changedBase && impact.mode === "impacted") {
  console.log("No mutants impacted by changes; skipping mutation gate.");
  process.exit(0);
}
const mutants = shardOf(selected, args.shard);

if (mutants.length === 0) {
  if (args.changedBase && impact.mode === "impacted" && args.shard) {
    console.log(
      `Shard ${args.shard.index}/${args.shard.total}: 0 of ${selected.length} impacted mutants; skipping.`,
    );
    process.exit(0);
  }
  console.error(
    args.filter
      ? `no mutants match --filter ${args.filter}`
      : args.shard
        ? `shard ${args.shard.index}/${args.shard.total} holds no mutants`
        : "mutants.json declares no mutants",
  );
  process.exit(1);
}
if (args.shard) {
  console.log(`Shard ${args.shard.index}/${args.shard.total}: ${mutants.length} of ${selected.length} mutants.`);
}

if (args.list) {
  for (const m of mutants) console.log(`${m.id}\n    ${m.control}\n    ${m.file}\n`);
  process.exit(0);
}

// --- Guard the working tree before touching anything. --------------------
const dirty = [...new Set(mutants.map((m) => m.file))].filter((f) => !gitIsClean(f));
if (dirty.length > 0) {
  console.error("Refusing to mutate files with uncommitted changes:");
  for (const f of dirty) console.error(`  ${f}`);
  console.error("\nCommit or stash first — an interrupted run restores the on-disk bytes, not your edits.");
  process.exit(2);
}

let inFlight = null; // { path, original }
function restore() {
  if (!inFlight) return;
  writeFileSync(inFlight.path, inFlight.original);
  inFlight = null;
}
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    restore();
    process.exit(130);
  });
}

// --- Baseline: every distinct test file must be green unmutated. -----------
const uniqueFiles = [...new Set(mutants.flatMap((m) => m.tests))];
console.log(`Baseline: ${uniqueFiles.length} unique test file(s) must pass unmutated.`);
const baselineTimeoutMs = Math.max(args.timeoutMs, uniqueFiles.length * 10_000);
const baseRes = await runTests(uniqueFiles, baselineTimeoutMs);
const byFile = new Map();
for (const entry of baseRes.testResults) {
  if (!entry?.name) continue;
  const rel = relative(ROOT, entry.name).replace(/\\/g, "/");
  byFile.set(rel, {
    status: entry.status,
    count: Array.isArray(entry.assertionResults) ? entry.assertionResults.length : 0,
  });
}

const redBaselines = [];
for (const file of uniqueFiles) {
  const info = byFile.get(file);
  if (baseRes.ok && info && info.status === "passed" && info.count > 0) {
    console.log(`  ok    ${file} (${info.count} tests)`);
  } else {
    const why = baseRes.timedOut
      ? " (timed out)"
      : !info
        ? " (missing from report)"
        : info.count === 0
          ? " (collected no tests)"
          : ` (${info.status})`;
    console.log(`  RED   ${file}${why}`);
    redBaselines.push(file);
  }
}
if (!baseRes.ok || redBaselines.length > 0) {
  console.error("\nBaseline is not green. Every mutant would die for free against it.");
  console.error(`\n--- batched baseline ---\n${tail(baseRes.output)}`);
  process.exit(2);
}

// --- Apply, run, restore. ------------------------------------------------
const survivors = [];
const misapplied = [];
let killed = 0;
let vitest = null;

console.log(`\nMutants: ${mutants.length}`);
try {
  for (const m of mutants) {
    const path = join(ROOT, m.file);
    const original = readFileSync(path, "utf8");
    const matches = countOccurrences(original, m.find);
    if (matches !== 1) {
      console.log(`  ERROR ${m.id} — \`find\` matched ${matches} times (expected exactly 1)`);
      misapplied.push({ id: m.id, matches });
      continue;
    }

    inFlight = { path, original };
    let res;
    try {
      writeFileSync(path, original.replace(m.find, m.replace));
      // A mutant known to hang declares its own shorter budget. The default has
      // to be generous enough for the slowest honest run on a contended runner;
      // a mutant we already expect to wedge only needs long enough to prove it,
      // and charging the full default for it dominated the gate's wall clock.
      if (canRunInProcess(m)) {
        if (!vitest) {
          vitest = await createVitest("test", {
            root: ROOT,
            watch: false,
            bail: 1,
            reporters: [],
            silent: true,
          });
          await vitest.standalone();
        }
        invalidateInProcess(vitest, path);
        const inProc = await runInProcess(vitest, m.tests, args.timeoutMs);
        if (inProc.fallback) {
          if (inProc.timedOut) {
            await vitest.close().catch(() => {});
            vitest = null;
          }
          res = await runTests(m.tests, args.timeoutMs, { bail: true });
        } else {
          res = inProc;
        }
      } else {
        res = await runTests(
          m.tests,
          m.timeoutSeconds ? m.timeoutSeconds * 1000 : args.timeoutMs,
          { bail: true },
        );
      }
    } finally {
      restore();
      if (vitest) invalidateInProcess(vitest, path);
    }

    if (res.timedOut) {
      // The baseline for this set completed, so the hang is the mutation's doing.
      // A control whose removal wedges the process is noticed about as loudly as
      // a control can be.
      killed++;
      console.log(`  killed ${m.id} (hung — deleting this control blocks forever)`);
    } else if (res.collected === 0) {
      console.log(`  ERROR ${m.id} — the declared tests collected nothing`);
      misapplied.push({ id: m.id, reason: "no tests collected" });
    } else if (res.ok) {
      console.log(`  LIVED ${m.id}`);
      survivors.push(m);
    } else {
      killed++;
      console.log(`  killed ${m.id}`);
    }
  }
} finally {
  if (vitest) {
    await vitest.close().catch(() => {});
    vitest = null;
  }
}

// --- Verdict. ------------------------------------------------------------
console.log(
  `\n${killed}/${mutants.length} killed, ${survivors.length} survived, ${misapplied.length} could not be applied.`,
);

if (misapplied.length > 0) {
  console.error("\nCould not be applied. A mutant that does not apply proves nothing:");
  for (const m of misapplied) {
    console.error(`  ${m.id}: ${m.reason ?? `find matched ${m.matches} times`}`);
  }
  console.error("Update tools/mutation/mutants.json to match the source, or remove the entry.");
}

if (survivors.length > 0) {
  console.error("\nSurvived. Nothing failed when these controls were deleted:");
  for (const m of survivors) {
    console.error(`\n  ${m.id}`);
    console.error(`    control: ${m.control}`);
    console.error(`    file:    ${relative(ROOT, join(ROOT, m.file))}`);
    console.error(`    tests:   ${m.tests.join(", ")}`);
  }
  console.error("\nEither the control is load-bearing and needs a test, or it is dead and should go.");
}

process.exitCode = 0;
process.exit(survivors.length + misapplied.length > 0 ? 1 : 0);
