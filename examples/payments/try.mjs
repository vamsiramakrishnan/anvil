// A runnable quickstart. Both examples use the same local contract. No live calls.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The cookbook tests pass an isolated parent directory for automatic cleanup.
const parent = process.argv[2] ?? "generated";
mkdirSync(parent, { recursive: true });
const work = mkdtempSync(join(parent, "payments-"));
const lookup = join(work, "lookup");
const full = join(work, "full");

// Don't inherit gateway settings or upstream credentials from the operator's shell.
function anvil(args, expected = 0) {
  const result = spawnSync(
    process.execPath,
    ["packages/cli/dist/bin-anvil.js", ...args, "--json"],
    {
      encoding: "utf8",
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      timeout: 60000,
    },
  );
  if (result.error) throw result.error;
  assert.equal(
    result.status,
    expected,
    `anvil ${args.join(" ")}\n${result.stderr || result.stdout}`,
  );
  return JSON.parse(expected ? result.stderr : result.stdout);
}

const compile = [
  "compile",
  "examples/payments/openapi.yaml",
  "--service",
  "payments",
  "--root",
  work,
];
const report = anvil([
  ...compile,
  "--profile",
  "examples/payments/lookup.profile.yaml",
  "--out",
  lookup,
]);
const catalog = anvil(["run", lookup, "catalog"]);
assert.equal(report.profile.sourceOperations, 4);
const skill = readFileSync(join(lookup, "skill", "reference", "operations.md"), "utf8");
assert.match(skill, /payments_get_payment/);
assert.doesNotMatch(skill, /create_refund/);
assert.deepEqual(
  catalog.operations.map((op) => op.id),
  ["payments.payments.get"],
);
const sdk = JSON.parse(readFileSync(join(lookup, "sdk", "manifest.json"), "utf8"));
assert.deepEqual(
  sdk.methods.map((m) => [m.operationId, m.mcpTool, m.effect]),
  [["payments.payments.get", "payments_get_payment", "read"]],
);
console.log(
  `1 of ${report.profile.sourceOperations} operations available. Only payment lookup is callable.`,
);
const tests = anvil(["selftest", lookup]);
assert.equal(tests.summary.fail, 0);
for (const id of ["surface", "fidelity", "error-mapping", "retry-read"]) {
  assert.ok(
    tests.checks.some((check) => check.id === id && check.status === "pass"),
    `Missing passing check: ${id}`,
  );
}
console.log(
  `MCP lookup against the local mock passed ${tests.summary.pass} checks, skipped ${tests.summary.skipped}.`,
);

anvil([...compile, "--manifest", "examples/payments/anvil.yaml", "--out", full]);
const refund = [
  "run",
  full,
  "refunds",
  "create",
  "--payment-id",
  "pay_123",
  "--amount",
  "4200",
  "--currency",
  "usd",
  "--reason",
  "duplicate_charge",
  "--dry-run",
];
const refusal = anvil(refund, 3);
assert.equal(refusal.error.code, "confirmation_required");
const missingKey = anvil([...refund, "--confirm"], 3);
assert.equal(missingKey.error.code, "idempotency_required");
console.log(`Refund blocked twice (${refusal.error.code}, ${missingKey.error.code}).`);
const plan = anvil([...refund, "--confirm", "--idempotency-key", "refund-pay_123-001"]);
assert.equal(plan.method, "POST");
assert.equal(new URL(plan.url).pathname, "/payments/pay_123/refunds");
assert.equal(plan.idempotencyKeyPresent, true);
assert.equal(plan.confirmationRequired, true);
console.log(
  `With confirmation and a key, Anvil planned ${plan.method} ${new URL(plan.url).pathname}. No refund sent.`,
);
console.log(`Inspect the lookup bundle with corepack pnpm anvil inspect ${lookup}`);
console.log(`Open ${lookup}/skill/SKILL.md or review ${lookup}/sdk/manifest.json.`);
