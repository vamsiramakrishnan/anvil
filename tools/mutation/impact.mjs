import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const GLOBAL_EXACT_FILES = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "turbo.json",
  "biome.json",
  "biome.jsonc",
  "knip.json",
  ".nvmrc",
  ".github/workflows/ci.yml",
]);

const GLOBAL_PREFIXES = ["tools/mutation/", "vendor/"];

const GLOBAL_REGEXES = [
  /^tsconfig(?:\.[^/]+)?\.json$/,
  /^vitest\.config\.[^/]+$/,
];

export function normalizeRepoPath(filePath) {
  return filePath.replace(/\\/g, "/").replace(/^\.\//, "");
}

export function isGlobalTriggerFile(filePath) {
  const norm = normalizeRepoPath(filePath);
  if (GLOBAL_EXACT_FILES.has(norm)) return true;
  if (GLOBAL_PREFIXES.some((prefix) => norm.startsWith(prefix))) return true;
  return GLOBAL_REGEXES.some((re) => re.test(norm));
}

export function scopeOfPath(filePath) {
  const norm = normalizeRepoPath(filePath);
  const pkgMatch = /^(packages\/[^/]+|apps\/[^/]+)(?:\/|$)/.exec(norm);
  if (pkgMatch) return pkgMatch[1];
  const dirMatch = /^(tools\/[^/]+|vendor\/[^/]+|scripts|docs|skills|examples)(?:\/|$)/.exec(norm);
  if (dirMatch) return dirMatch[1];
  return norm;
}

export function buildWorkspaceGraph(rootDir) {
  const nameToScope = new Map();
  const manifests = [];

  for (const parent of ["packages", "apps"]) {
    const parentDir = join(rootDir, parent);
    if (!existsSync(parentDir)) continue;
    for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const scope = `${parent}/${entry.name}`;
      const manifestPath = join(rootDir, scope, "package.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (manifest.name) {
        nameToScope.set(manifest.name, scope);
      }
      manifests.push({ scope, manifest });
    }
  }

  const reverseDeps = new Map();
  for (const { scope } of manifests) {
    reverseDeps.set(scope, new Set());
  }

  for (const { scope, manifest } of manifests) {
    const depMaps = [
      manifest.dependencies,
      manifest.devDependencies,
      manifest.optionalDependencies,
      manifest.peerDependencies,
    ];
    for (const deps of depMaps) {
      if (!deps) continue;
      for (const depName of Object.keys(deps)) {
        const depScope = nameToScope.get(depName);
        if (depScope && reverseDeps.has(depScope)) {
          reverseDeps.get(depScope).add(scope);
        }
      }
    }
  }

  return { scopes: new Set(manifests.map((m) => m.scope)), reverseDeps };
}

export function expandReverseClosure(initialScopes, reverseDeps) {
  const affected = new Set();
  const queue = [];

  for (const scope of initialScopes) {
    if (!affected.has(scope)) {
      affected.add(scope);
      queue.push(scope);
    }
  }

  while (queue.length > 0) {
    const current = queue.shift();
    const dependents = reverseDeps.get(current);
    if (!dependents) continue;
    for (const dep of dependents) {
      if (!affected.has(dep)) {
        affected.add(dep);
        queue.push(dep);
      }
    }
  }

  return affected;
}

export function computeChangedFiles(baseRef, rootDir) {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", baseRef], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    return {
      ok: false,
      reason: `base ref ${JSON.stringify(baseRef)} is invalid or missing (${error.message})`,
      files: [],
    };
  }

  try {
    const out = execFileSync("git", ["diff", "--name-only", `${baseRef}...HEAD`], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const files = out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map(normalizeRepoPath);
    return { ok: true, reason: null, files };
  } catch (error) {
    return {
      ok: false,
      reason: `git diff against ${JSON.stringify(baseRef)} failed (${error.message})`,
      files: [],
    };
  }
}

export function selectImpactedMutants({ mutants, changedFiles, graph }) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    return {
      mode: "full",
      reason: "no changed files detected; failing closed to full corpus",
      mutants,
      affectedScopes: [],
    };
  }

  const normalizedFiles = changedFiles.map(normalizeRepoPath);
  const globalHits = normalizedFiles.filter(isGlobalTriggerFile);
  if (globalHits.length > 0) {
    return {
      mode: "full",
      reason: `global trigger modified (${globalHits.slice(0, 3).join(", ")})`,
      mutants,
      affectedScopes: [],
    };
  }

  const knownScopes = graph.scopes;
  const seedScopes = new Set();
  const changedSet = new Set(normalizedFiles);

  for (const file of normalizedFiles) {
    const scope = scopeOfPath(file);
    if (knownScopes.has(scope)) {
      seedScopes.add(scope);
      continue;
    }
    if (scope === "docs") {
      seedScopes.add("apps/docs");
      seedScopes.add("scripts");
      continue;
    }
    if (scope === "scripts" || scope.startsWith("tools/")) {
      seedScopes.add(scope);
      continue;
    }
    return {
      mode: "full",
      reason: `unmapped path changed (${file}); failing closed to full corpus`,
      mutants,
      affectedScopes: [],
    };
  }

  const affectedScopes = expandReverseClosure(seedScopes, graph.reverseDeps);
  const impacted = mutants.filter((m) => {
    const fileNorm = normalizeRepoPath(m.file);
    if (changedSet.has(fileNorm)) return true;
    const fileScope = scopeOfPath(fileNorm);
    if (affectedScopes.has(fileScope)) return true;
    if (Array.isArray(m.tests)) {
      for (const testFile of m.tests) {
        const testNorm = normalizeRepoPath(testFile);
        if (changedSet.has(testNorm)) return true;
        if (affectedScopes.has(scopeOfPath(testNorm))) return true;
      }
    }
    return false;
  });

  return {
    mode: "impacted",
    reason: `impacted scopes: ${[...affectedScopes].sort().join(", ")}`,
    mutants: impacted,
    affectedScopes: [...affectedScopes].sort(),
  };
}

export function resolveMutationImpact({ mutants, baseRef, rootDir }) {
  const diff = computeChangedFiles(baseRef, rootDir);
  if (!diff.ok) {
    return {
      mode: "full",
      reason: diff.reason,
      mutants,
      affectedScopes: [],
      changedFiles: [],
    };
  }
  const graph = buildWorkspaceGraph(rootDir);
  const selection = selectImpactedMutants({
    mutants,
    changedFiles: diff.files,
    graph,
  });
  return {
    ...selection,
    changedFiles: diff.files,
  };
}
