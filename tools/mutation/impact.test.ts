import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildWorkspaceGraph,
  expandReverseClosure,
  resolveMutationImpact,
  selectImpactedMutants,
} from "./impact.mjs";

const rootDir = resolve(fileURLToPath(new URL("../../", import.meta.url)));

const SAMPLE_MUTANTS = [
  {
    id: "air/digest",
    file: "packages/air/src/hash.ts",
    tests: ["packages/air/src/hash.vectors.test.ts"],
  },
  {
    id: "compiler/validate",
    file: "packages/compiler/src/validate.ts",
    tests: ["packages/compiler/src/auth-normalization.test.ts"],
  },
  {
    id: "generators/sdk",
    file: "packages/generators/src/sdk/plan.ts",
    tests: ["packages/generators/src/sdk.test.ts"],
  },
  {
    id: "cli/cmd-adopt",
    file: "packages/compiler/src/adopt/air.ts",
    tests: ["packages/cli/src/cmd-adopt.test.ts"],
  },
  {
    id: "runtime/wire",
    file: "packages/runtime/src/wire.ts",
    tests: ["packages/runtime/src/wire-gate.test.ts"],
  },
  {
    id: "docs/mutant-counts",
    file: "apps/docs/scripts/lib/mutant-counts.mjs",
    tests: ["packages/cli/src/docs-mutant-counts.test.ts"],
  },
  {
    id: "docs/prose-lint",
    file: "scripts/lint-writing-style.mjs",
    tests: ["packages/cli/src/prose-lint.test.ts"],
  },
];

describe("mutant coverage impact map", () => {
  it("builds transitive reverse dependencies across real workspace packages", () => {
    const graph = buildWorkspaceGraph(rootDir);
    expect(graph.scopes.has("packages/air")).toBe(true);
    expect(graph.scopes.has("packages/cli")).toBe(true);

    const cliClosure = expandReverseClosure(["packages/cli"], graph.reverseDeps);
    expect([...cliClosure]).toEqual(["packages/cli"]);

    const airClosure = expandReverseClosure(["packages/air"], graph.reverseDeps);
    expect(airClosure.has("packages/compiler")).toBe(true);
    expect(airClosure.has("packages/generators")).toBe(true);
    expect(airClosure.has("packages/cli")).toBe(true);
  });

  it("narrows PR mutations to directly changed package and reverse dependents", () => {
    const graph = buildWorkspaceGraph(rootDir);
    const result = selectImpactedMutants({
      mutants: SAMPLE_MUTANTS,
      changedFiles: ["packages/generators/src/sdk/plan.ts"],
      graph,
    });

    expect(result.mode).toBe("impacted");
    const ids = result.mutants.map((m) => m.id);
    expect(ids).toContain("generators/sdk");
    expect(ids).toContain("cli/cmd-adopt");
    expect(ids).toContain("docs/mutant-counts");
    expect(ids).not.toContain("air/digest");
    expect(ids).not.toContain("compiler/validate");
    expect(ids).not.toContain("runtime/wire");
  });

  it("picks up docs and prose lint mutants when docs markdown changes", () => {
    const graph = buildWorkspaceGraph(rootDir);
    const result = selectImpactedMutants({
      mutants: SAMPLE_MUTANTS,
      changedFiles: ["docs/reference/cli.md"],
      graph,
    });

    expect(result.mode).toBe("impacted");
    const ids = result.mutants.map((m) => m.id);
    expect(ids).toEqual(["docs/mutant-counts", "docs/prose-lint"]);
  });

  it("fails closed to full corpus on global config/workflow changes", () => {
    const graph = buildWorkspaceGraph(rootDir);
    for (const file of [
      "package.json",
      "pnpm-lock.yaml",
      "tsconfig.base.json",
      "vitest.config.ts",
      "tools/mutation/run.mjs",
      ".github/workflows/ci.yml",
    ]) {
      const result = selectImpactedMutants({
        mutants: SAMPLE_MUTANTS,
        changedFiles: [file],
        graph,
      });
      expect(result.mode).toBe("full");
      expect(result.mutants).toHaveLength(SAMPLE_MUTANTS.length);
    }
  });

  it("fails closed to full corpus when diff is empty or base ref is invalid", () => {
    const graph = buildWorkspaceGraph(rootDir);
    const emptyRes = selectImpactedMutants({
      mutants: SAMPLE_MUTANTS,
      changedFiles: [],
      graph,
    });
    expect(emptyRes.mode).toBe("full");
    expect(emptyRes.mutants).toHaveLength(SAMPLE_MUTANTS.length);

    const badRefRes = resolveMutationImpact({
      mutants: SAMPLE_MUTANTS,
      baseRef: "refs/heads/does-not-exist-anywhere-12345",
      rootDir,
    });
    expect(badRefRes.mode).toBe("full");
    expect(badRefRes.reason).toContain("invalid or missing");
    expect(badRefRes.mutants).toHaveLength(SAMPLE_MUTANTS.length);
  });

  it("fails closed on unmapped root/example/skill paths", () => {
    const graph = buildWorkspaceGraph(rootDir);
    const res = selectImpactedMutants({
      mutants: SAMPLE_MUTANTS,
      changedFiles: ["examples/payments/openapi.yaml"],
      graph,
    });
    expect(res.mode).toBe("full");
    expect(res.mutants).toHaveLength(SAMPLE_MUTANTS.length);
  });
});
