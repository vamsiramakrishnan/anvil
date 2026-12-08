import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Resolve @anvil/* workspace packages to their TS source so the suite runs
// without a prior build step. Keep this list in sync with packages/*.
const pkg = (name: string) =>
  fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url));

const sharedTestConfig = {
  environment: "node",
  globals: false,
  /**
   * Vitest's 5s default is sized for unit tests. Much of this suite is not:
   * the CLI tests import gateway estates, compile them, certify bundles, boot
   * MCP servers over a real transport, and drive the simulator — each doing
   * real filesystem work in a temp dir.
   *
   * Those tests are fast on an idle machine (the estate-import lifecycle case
   * that forced this runs in ~800ms locally) and nowhere near the limit on
   * their own. Under CI, where turbo runs packages in parallel on a contended
   * runner, the same case exceeded 5s and failed the build. Two different
   * files hit it, so the cause is the default rather than any one test.
   *
   * 30s is chosen to absorb that contention without hiding a real hang: a test
   * that genuinely deadlocks still fails, just less promptly. If a test needs
   * more than this, it is doing too much and should be split rather than
   * granted its own longer timeout.
   */
  testTimeout: 30_000,
  hookTimeout: 30_000,
};

const ISOLATED_TEST_FILES = [
  "packages/console/src/ui/dev/vite-config.test.ts",
  "packages/mcp-runtime/src/loopback-guard.test.ts",
  "packages/harness/src/fuzz/fixture.test.ts",
  "packages/cli/src/commands/console.test.ts",
  "packages/legacy-bridge/src/broker.test.ts",
];

// Slow integration/E2E CLI suites already covered by the 4-shard Node 22 test
// matrix; excluded during the minimum-runtime (Node 20.19.0) compatibility check
// so `minimum-runtime (cli)` stays fast without losing Node 20 API coverage.
const MINIMUM_RUNTIME_CLI_EXCLUDES =
  process.env.ANVIL_MIN_RUNTIME_CLI === "1"
    ? [
        "packages/cli/src/cookbook-snippets.test.ts",
        "packages/cli/src/estate-scale.test.ts",
        "packages/cli/src/wso2-apictl*.test.ts",
        "packages/cli/src/branchyard-e2e.test.ts",
        "packages/cli/src/certify-publish.test.ts",
        "packages/cli/src/cmd-fuzz.test.ts",
      ]
    : [];

export default defineConfig({
  resolve: {
    alias: {
      "@anvil/compiler/legacy": fileURLToPath(
        new URL("./packages/compiler/src/legacy/index.ts", import.meta.url),
      ),
      "@anvil/air/fs": fileURLToPath(new URL("./packages/air/src/fs.ts", import.meta.url)),
      "@anvil/air": pkg("air"),
      "@anvil/fuzz": pkg("fuzz"),
      "@anvil/runtime": pkg("runtime"),
      "@anvil/compiler": pkg("compiler"),
      "@anvil/generators": pkg("generators"),
      "@anvil/harness": pkg("harness"),
      "@anvil/legacy-bridge": pkg("legacy-bridge"),
      "@anvil/refinement": pkg("refinement"),
      "@anvil/system-pack": pkg("system-pack"),
      "@anvil/simulator": pkg("simulator"),
      "@anvil/certification": pkg("certification"),
      "@anvil/targets": pkg("targets"),
      "@anvil/test-support": pkg("test-support"),
      "@anvil/console": pkg("console"),
    },
  },
  test: {
    ...sharedTestConfig,
    // tools/** is included so both the naming-conformance ratchet and mutation
    // impact map are vitest-testable modules.
    projects: [
      {
        extends: true,
        test: {
          ...sharedTestConfig,
          name: "fast-unit",
          pool: "threads",
          isolate: false,
          include: ["packages/**/*.test.ts", "tools/**/*.test.ts"],
          exclude: [
            "**/node_modules/**",
            "packages/cli/src/cmd-estate.test.ts",
            ...ISOLATED_TEST_FILES,
            ...MINIMUM_RUNTIME_CLI_EXCLUDES,
          ],
        },
      },
      {
        extends: true,
        test: {
          ...sharedTestConfig,
          name: "default",
          pool: "threads",
          isolate: true,
          // `*.test.tsx` is the console UI's React tests (happy-dom, opted in per file);
          // ISOLATED_TEST_FILES use vi.mock, vi.stubEnv, or vi.useFakeTimers.
          include: ["packages/**/*.test.tsx", ...ISOLATED_TEST_FILES],
          exclude: ["**/node_modules/**"],
        },
      },
      {
        extends: true,
        test: {
          ...sharedTestConfig,
          name: "chdir-forks",
          pool: "forks",
          // Isolates tests calling process.chdir(), which vmThreads workers forbid.
          include: ["packages/cli/src/cmd-estate.test.ts"],
        },
      },
    ],
  },
});
