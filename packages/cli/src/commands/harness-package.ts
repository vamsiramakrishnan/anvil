import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { type AirDocument, effectClassOf, isDirectlyCallable, type Operation } from "@anvil/air";
import type { GrantEntry } from "@anvil/runtime";
import type { Command } from "commander";
import { harnessCliSource, harnessOperations } from "../harness-cli-source.js";
import type { CliIO } from "../io.js";
import { buildSearchIndex, SEARCH_SCHEMA_PATH, searchJsonSchema } from "../search-index.js";
import { registerConnectorSdk } from "./connectors-sdk.js";
import type { CommandContext } from "./context.js";
import { annotate } from "./meta.js";

/** Where a harness home keeps the composite (`@anvil/generators`' COMPOSE_DIR). */
const COMPOSE_DIR_NAME = "_compose";

/**
 * Harness packaging for Branchyard (docs/branchyard.md, ADR-0029):
 *
 * - `anvil package harness <bundle> --out <dir>` writes one connector's
 *   self-contained package for a harness home: `SKILL.md` (routing and
 *   safety, small), `reference/` (operations, errors, idempotency,
 *   workflows), `schemas/` and `examples/`, `python/` and `typescript/` (the
 *   SDKs), `bin/<connector>` (the CLI), and `harness.json`. Everything in it
 *   runs in gateway mode.
 * - `anvil connectors index --grants <file> --out INDEX.md <bundle...>`
 *   writes the index a harness's instructions point at: one short entry per
 *   GRANTED connector.
 */

/**
 * The connector id the gateway serves a bundle under — exactly the fleet's
 * rule: the bundle's id as `discoverBundles` names it beneath the workspace
 * the gateway serves (its workspace-relative path, so `<ws>/team/github` is
 * `team/github`), folded by `fleetToolPrefix` (`team_github`). Without a
 * workspace the bundle is taken as served alone, which `discoverBundles`
 * names by its directory name. Undefined when the workspace does not serve
 * the bundle.
 */
async function servedConnectorId(
  bundleDir: string,
  workspace: string | undefined,
): Promise<string | undefined> {
  const { discoverBundles } = await import("@anvil/generators");
  const { fleetToolPrefix } = await import("@anvil/mcp-runtime");
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  const target = real(bundleDir);
  const found = discoverBundles(real(workspace ?? bundleDir)).find(
    (bundle) => real(bundle.dir) === target,
  );
  return found ? fleetToolPrefix(found.id) : undefined;
}

function notServed(io: CliIO, bundle: string, workspace: string): number {
  io.err(
    `anvil: ${bundle} is not a bundle the workspace ${workspace} serves (bundles are found as \`anvil serve mcp <workspace> --fleet\` finds them).`,
  );
  return 1;
}

/** Agent Skills names are [a-z0-9-]. */
function skillName(connector: string): string {
  return (
    connector
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "connector"
  );
}

function firstSentence(text: string): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  const match = /^(.+?[.!?])(\s|$)/.exec(trimmed);
  return (match ? (match[1] as string) : trimmed).slice(0, 240);
}

export function registerPackageHarness(pkg: Command, ctx: CommandContext): void {
  pkg
    .command("harness")
    .summary("Package one connector for a Branchyard harness home (gateway mode).")
    .description(
      "Writes <out>/SKILL.md, search.json, reference/, schemas/, examples/, python/, typescript/, bin/<connector>, and harness.json. search.json lists every approved operation (sorted by id, the same bytes for the same bundle) and points at one input schema file per operation under schemas/. The SDKs and CLI call the Anvil gateway named by ANVIL_GATEWAY_URL with the token in ANVIL_GATEWAY_TOKEN_FILE and never read an upstream credential. The CLI needs Node.js 18+, the Python SDK Python 3.9+, the TypeScript SDK a TypeScript build or a runtime that strips types.",
    )
    .argument("<bundle>", "compiled bundle directory")
    .requiredOption(
      "--out <dir>",
      "the package directory to write (replaced if it holds a previous package)",
    )
    .option(
      "--connector <id>",
      "the connector id the gateway serves this bundle under (default: its fleet id under --workspace)",
    )
    .option(
      "--workspace <dir>",
      "the workspace the gateway serves (`anvil serve mcp <dir> --fleet`); the bundle's connector id is its path there, folded as the fleet folds it (default: the bundle served alone, named by its directory)",
    )
    .option(
      "--skill-mode <mode>",
      "full (default): SKILL.md lists every operation; lean: at most 4 KB, with one line per capability and a pointer to search.json",
      "full",
    )
    .action(
      async (
        bundle: string,
        opts: { out: string; connector?: string; workspace?: string; skillMode: string },
      ) => {
        ctx.code = await runPackageHarness(bundle, opts, ctx.io);
      },
    );
}

export function registerConnectors(parent: Command, ctx: CommandContext): void {
  const connectors = annotate(
    parent
      .command("connectors")
      .summary("Build a harness index or an SDK across connectors.")
      .description(
        "Package Branchyard connectors together or project an AIPlex catalog into one client.",
      ),
    { mutates: true },
  );
  registerConnectorSdk(connectors, ctx);
  connectors
    .command("index")
    .summary("Write INDEX.md: one short entry per granted connector.")
    .description(
      "Reads a grant (a JSON array of {connector, operations, mode, account?, confirm?} entries, or an object with a `grants` array) and writes one entry for each bundle a grant entry names: what it is for, when to use it, and where its skill is. Ungranted bundles are left out.",
    )
    .argument("<bundles...>", "compiled bundle directories")
    .requiredOption("--grants <file>", "the grant JSON")
    .requiredOption("--out <file>", "where to write INDEX.md")
    .option(
      "--skills-root <dir>",
      "the directory holding the packaged connectors, as INDEX.md should name it (default: the directory of --out)",
    )
    .option(
      "--workspace <dir>",
      "the workspace the gateway serves; each bundle's connector id is its path there, folded as the fleet folds it (default: each bundle served alone, named by its directory)",
    )
    .action(
      async (
        bundles: string[],
        opts: { grants: string; out: string; skillsRoot?: string; workspace?: string },
      ) => {
        ctx.code = await runConnectorsIndex(bundles, opts, ctx.io);
      },
    );
  connectors
    .command("compose")
    .summary(
      "Write the composite SDK: every connector behind one client, and flows (DAGs) across them.",
    )
    .description(
      "Writes <out>/SKILL.md, compose.json, python/anvil_compose and typescript/ for the given bundles. The composite wraps each connector's own generated SDK (it calls their methods, so every gate still applies) and adds Flow: step, map, when, plan, validate, dry_run, run and compensate. With --layout harness (the default) the connector SDKs are the packages `anvil package harness` wrote under --skills-root; with --layout bundle they are each bundle's own sdk/.",
    )
    .argument("<bundles...>", "compiled bundle directories")
    .requiredOption(
      "--out <dir>",
      "the composite directory to write (replaced if it holds a previous composite)",
    )
    .option(
      "--skills-root <dir>",
      "the directory holding the packaged connectors, one per connector id (default: the directory of --out)",
    )
    .option(
      "--workspace <dir>",
      "the workspace the gateway serves; each bundle's connector id is its path there, folded as the fleet folds it (default: each bundle served alone, named by its directory)",
    )
    .option("--layout <layout>", "harness | bundle", "harness")
    .action(
      async (
        bundles: string[],
        opts: { out: string; skillsRoot?: string; workspace?: string; layout: string },
      ) => {
        ctx.code = await runConnectorsCompose(bundles, opts, ctx.io);
      },
    );
}

async function loadBundleAir(bundle: string): Promise<AirDocument> {
  const { loadAir } = await import("@anvil/refinement");
  return loadAir(bundle);
}

/** The operations a harness can call: the gateway's served set (approved, directly callable). */
function callable(air: AirDocument) {
  return air.operations.filter((op) => op.state === "approved" && isDirectlyCallable(op));
}

function capabilityLine(air: AirDocument): string {
  const approved = callable(air);
  const reads = approved.filter((op) => op.effect.kind === "read").length;
  const writes = approved.length - reads;
  const resources = [...new Set(approved.map((op) => op.effect.resource).filter(Boolean))];
  return `${reads} read and ${writes} write operation(s)${resources.length > 0 ? ` over ${resources.slice(0, 6).join(", ")}` : ""}`;
}

/** What the service is for, from what AIR records: its name and its operations' own summaries. */
function servicePurpose(air: AirDocument): string {
  const title = air.service.displayName ?? air.service.id;
  const summaries = callable(air)
    .map((op) => firstSentence(op.description || op.displayName).replace(/[.!?]$/, ""))
    .filter(Boolean)
    .slice(0, 4);
  return summaries.length > 0 ? `${title}: ${summaries.join("; ")}.` : `${title}.`;
}

/** The Effect column of a harness skill: what the call does, and whether it can be undone (ADR-0030). */
function effectLabel(op: Operation): string {
  switch (effectClassOf(op)) {
    case "read":
      return "read";
    case "reversible":
      return "write, can be undone";
    case "compensable":
      return "write, can be compensated (not undone)";
    default:
      return op.effect.draft
        ? "write, cannot be undone (has a draft form)"
        : "write, cannot be undone";
  }
}

/** The undo a reversible or compensable operation declares. */
function declaredUndo(
  op: Operation,
): { kind: "inverse" | "compensate"; operation: string } | undefined {
  const effectClass = effectClassOf(op);
  if (effectClass === "reversible" && op.effect.inverse) {
    return { kind: "inverse", operation: op.effect.inverse.operation };
  }
  if (effectClass === "compensable" && op.effect.compensate) {
    return { kind: "compensate", operation: op.effect.compensate.operation };
  }
  return undefined;
}

function skillMd(
  air: AirDocument,
  connector: string,
  pythonPackage: string,
  client: string,
): string {
  const ops = harnessOperations(air);
  const title = air.service.displayName ?? air.service.id;
  const purpose = servicePurpose(air);
  const rows = ops.map((op) => {
    const method = op.id;
    const operation = air.operations.find((o) => o.id === method);
    const python = operation?.canonicalName ?? method;
    const effect = operation ? effectLabel(operation) : op.effect;
    return `| \`${connector} ${op.command.join(" ")}\` | \`${python}\` | ${effect}${op.confirm.required ? ", needs confirm" : ""} | ${op.title} |`;
  });
  const firstRead = ops.find((op) => op.effect === "read");
  const requiredFlags = (op: (typeof ops)[number]) =>
    op.inputs
      .filter((input) => input.required)
      .map((input) => `${input.flag} <${input.key}>`)
      .join(" ");
  return `---
name: ${skillName(connector)}
description: Use when a task needs ${title} — ${capabilityLine(air)}. Calls go through the Anvil gateway; this branch's grant decides what is allowed.
---

# ${title} (connector \`${connector}\`)

${purpose}

## Call it

Everything here already talks to the Anvil gateway: \`ANVIL_GATEWAY_URL\` and
\`ANVIL_GATEWAY_TOKEN_FILE\` are set for you. Never look for, ask for, or set an
upstream token; the gateway holds it.

- **CLI** — \`bin/${connector}\` (Node.js 18+). \`bin/${connector} --help\` lists commands;
  \`<command> --help\` and \`<command> --schema\` show one operation.${
    firstRead
      ? `\n  Example: \`bin/${connector} ${firstRead.command.join(" ")}${requiredFlags(firstRead) ? ` ${requiredFlags(firstRead)}` : ""}\``
      : ""
  }
- **Python** — \`PYTHONPATH=<this directory>/python\`, then
  \`from ${pythonPackage} import ${client}\`; \`${client}()\` picks up the gateway.
- **TypeScript** — \`typescript/\` holds the SDK source (\`new ${client}()\`);
  build it with \`tsc\` or run it with a runtime that strips types.

## Operations

| CLI | Python method | Effect | What it does |
| --- | --- | --- | --- |
${rows.join("\n")}

## Safety

- Preview first: \`--dry-run\` (CLI) or \`dry_run=True\` (Python) runs every check
  and returns the request plan; nothing reaches the upstream.
- A mutation marked "needs confirm" runs only with \`--confirm\` /
  \`confirm=True\`. Pass it only when the task asks for that effect.
- Where an operation takes an idempotency key, reuse the same key to retry the
  same intent; never invent a new one for a retry.
- "Cannot be undone" means exactly that: once it runs, nothing takes it back.
  Where a write can be undone or compensated, the call's result names the
  undo (\`_meta.effect.undo\`); undoing is an ordinary call under this grant.

## When a call is refused

- \`policy_denied\` with \`details.code: "policy/grant_denied"\` — this branch's grant
  does not allow the operation (\`details.rule\` names the entry). Do not retry or
  work around it; report what you needed.
- \`confirmation_required\` with \`details.code: "policy/grant_confirmation_required"\`
  — the grant does not let this branch confirm that mutation. Report it.
- \`auth_required\` with \`details.code\` \`connector/not_connected\` or
  \`connector/needs_reconnect\` — the person has to connect the account. Tell them
  which connector (\`details.connector\`); there is no link for you to follow.

Read on demand: \`reference/operations.md\` (every operation's contract),
\`reference/errors.md\`, \`reference/idempotency.md\`, \`reference/workflows.md\`.
`;
}

/** The most a lean SKILL.md may hold, in bytes (contract v2, item 3). */
export const LEAN_SKILL_MAX_BYTES = 4096;

/**
 * The lean SKILL.md: frontmatter, the safety rules, one line per capability
 * with its operation count, and pointers to `search.json` and `reference/`.
 * The capability lines stop when the file would pass 4 KB; the line that ends
 * the list says how many were left out, so the cap holds for any bundle.
 */
export function leanSkillMd(
  air: AirDocument,
  connector: string,
  index: ReturnType<typeof buildSearchIndex>["index"],
): string {
  const title = air.service.displayName ?? air.service.id;
  const description = `Use when a task needs ${title} — ${capabilityLine(air)}. Calls go through the Anvil gateway; this branch's grant decides what is allowed.`;
  const head = `---
name: ${skillName(connector)}
description: ${JSON.stringify(description.length > 400 ? `${description.slice(0, 397)}...` : description)}
---

# ${title} (connector \`${connector}\`)

Everything here already talks to the Anvil gateway (\`ANVIL_GATEWAY_URL\`,
\`ANVIL_GATEWAY_TOKEN_FILE\`). Never look for, ask for, or set an upstream token.

## Safety

- Preview with \`--dry-run\`; nothing reaches the upstream.
- A write marked \`confirm\` in \`search.json\` runs only with \`--confirm\`, and only when the task asks for that effect.
- Reuse an idempotency key to retry the same intent; never invent a new one.
- A \`policy_denied\` or \`auth_required\` answer is final: report it, do not work around it.

## Find an operation

Search \`search.json\` (id, title, summary, effect, terms, input schema, CLI line);
call it with \`bin/${connector}\`. The full table is \`reference/operations.md\`;
errors are in \`reference/errors.md\`.

## Capabilities
`;
  const counts = new Map<string, number>();
  for (const op of index.operations) counts.set(op.resource, (counts.get(op.resource) ?? 0) + 1);
  const names = new Map(
    air.capabilities.map((capability) => [capability.id, capability.displayName]),
  );
  const lines = [...counts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([resource, count]) => {
      const name = names.get(resource);
      const label = name && name !== resource ? ` (${name.replace(/\s+/g, " ").slice(0, 60)})` : "";
      return `- \`${resource}\`${label}: ${count} operation${count === 1 ? "" : "s"}`;
    });
  const bytes = (text: string) => Buffer.byteLength(text, "utf8");
  const kept: string[] = [];
  let used = bytes(head);
  for (const line of lines) {
    const rest = lines.length - kept.length - 1;
    const reserve = rest > 0 ? 80 : 0;
    if (used + bytes(line) + 1 + reserve > LEAN_SKILL_MAX_BYTES - 1) break;
    kept.push(line);
    used += bytes(line) + 1;
  }
  const left = lines.length - kept.length;
  if (left > 0)
    kept.push(`- ... and ${left} more capabilit${left === 1 ? "y" : "ies"}: see \`search.json\``);
  return `${head}${kept.join("\n")}\n`;
}

function errorsMd(connector: string): string {
  return `---
name: ${skillName(connector)}-errors
description: Every error code a gateway call can return and what to do about it. Read when a call fails, before deciding whether to retry.
---

# Errors (gateway mode)

A failed call returns, or raises, one structured error:

\`\`\`json
{ "error": { "code": "policy_denied", "message": "...", "retryable": false, "safe_to_retry": false, "operation": "...", "trace_id": "...", "details": { "code": "policy/grant_denied" } } }
\`\`\`

The CLI prints it on stderr and exits with the code's number; the Python SDK
raises \`AnvilError\` (\`.code\`, \`.details\`); the TypeScript SDK throws it.

| Code | CLI exit | What to do |
| --- | --- | --- |
| \`validation_error\` | 2 | Fix the input (\`details.missing\` lists required fields). Do not retry unchanged. |
| \`confirmation_required\` | 3 | Add \`--confirm\` only if the task asks for the effect. With \`details.code: "policy/grant_confirmation_required"\` the grant forbids it: report. |
| \`idempotency_required\` | 3 | Supply an idempotency key. |
| \`auth_required\` | 4 | \`connector/not_connected\` or \`connector/needs_reconnect\`: the person must connect the account. Otherwise this turn's gateway token was refused: report. |
| \`permission_denied\` | 4 | The upstream refused the connected account. Report. |
| \`policy_denied\` | 5 | \`policy/grant_denied\`: outside this branch's grant. Other \`details.code\` values are gateway policy (rate, spend). Do not retry. |
| \`unsafe_retry_blocked\` | 5 | The call may have happened; do not repeat it blindly. |
| \`not_found\` / \`conflict\` | 6 | The upstream's answer about the resource. Do not retry unchanged. |
| \`rate_limited\` / \`upstream_timeout\` / \`upstream_unavailable\` | 7 | Transient. Retry only when \`safe_to_retry\` is true. |
`;
}

async function writeSdk(
  air: AirDocument,
  connector: string,
  out: string,
  language: "python" | "typescript",
): Promise<void> {
  const { generateSdks } = await import("@anvil/generators");
  const files = generateSdks(air, { gatewayConnector: connector });
  const prefix = `sdk/${language}/`;
  for (const [path, text] of Object.entries(files)) {
    if (!path.startsWith(prefix)) continue;
    const target = join(out, language, path.slice(prefix.length));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text, "utf8");
  }
}

async function runPackageHarness(
  bundle: string,
  opts: { out: string; connector?: string; workspace?: string; skillMode?: string },
  io: CliIO,
): Promise<number> {
  const skillMode = opts.skillMode ?? "full";
  if (skillMode !== "full" && skillMode !== "lean") {
    io.err(`anvil: --skill-mode is full or lean, not '${skillMode}'.`);
    return 1;
  }
  const { harnessBundleHash, resolveBundleDir, sdkPlan } = await import("@anvil/generators");
  let bundleDir: string;
  let air: AirDocument;
  try {
    bundleDir = resolveBundleDir(bundle);
    air = await loadBundleAir(bundleDir);
  } catch (error) {
    io.err(`anvil: ${bundle} is not a compiled bundle: ${(error as Error).message}`);
    return 1;
  }
  const connector = opts.connector ?? (await servedConnectorId(bundleDir, opts.workspace));
  if (connector === undefined) return notServed(io, bundle, opts.workspace as string);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(connector)) {
    io.err(`anvil: connector id '${connector}' must be 1-64 of [A-Za-z0-9_-].`);
    return 1;
  }
  const approved = callable(air);
  if (approved.length === 0) {
    io.err(`anvil: ${bundle} has no approved, callable operations; there is nothing to package.`);
    return 1;
  }
  let hash: string;
  try {
    hash = harnessBundleHash(bundleDir);
  } catch (error) {
    io.err(`anvil: cannot hash ${bundle}: ${(error as Error).message}`);
    return 1;
  }
  let search: ReturnType<typeof buildSearchIndex>;
  try {
    search = buildSearchIndex(air, connector, hash);
  } catch (error) {
    io.err(`anvil: ${(error as Error).message}.`);
    return 1;
  }
  const out = resolve(opts.out);
  if (existsSync(out)) {
    const entries = readdirSync(out);
    if (entries.length > 0 && !entries.includes("harness.json")) {
      io.err(
        `anvil: ${out} exists and is not a harness package; refusing to replace it. Choose an empty or new --out.`,
      );
      return 1;
    }
    rmSync(out, { recursive: true, force: true });
  }
  mkdirSync(join(out, "reference"), { recursive: true });

  const plan = sdkPlan(air, { gatewayConnector: connector });
  const pythonPackage = `anvil_${plan.service.names.snake}`;
  const client = `${plan.service.names.pascal}Client`;
  writeFileSync(
    join(out, "SKILL.md"),
    skillMode === "lean"
      ? leanSkillMd(air, connector, search.index)
      : skillMd(air, connector, pythonPackage, client),
    "utf8",
  );
  writeFileSync(join(out, "reference", "errors.md"), errorsMd(connector), "utf8");
  const skillDir = join(bundleDir, "skill");
  for (const name of ["operations.md", "idempotency.md", "workflows.md", "capabilities.md"]) {
    const source = join(skillDir, "reference", name);
    if (existsSync(source)) cpSync(source, join(out, "reference", name));
  }
  for (const dir of ["schemas", "examples"]) {
    const source = join(skillDir, dir);
    if (existsSync(source)) cpSync(source, join(out, dir), { recursive: true });
  }
  for (const [path, text] of Object.entries(search.schemas)) {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), text, "utf8");
  }
  mkdirSync(join(out, "schemas"), { recursive: true });
  writeFileSync(join(out, SEARCH_SCHEMA_PATH), searchJsonSchema(), "utf8");
  writeFileSync(join(out, "search.json"), `${JSON.stringify(search.index, null, 2)}\n`, "utf8");
  await writeSdk(air, connector, out, "python");
  await writeSdk(air, connector, out, "typescript");
  mkdirSync(join(out, "bin"), { recursive: true });
  const bin = join(out, "bin", connector);
  writeFileSync(bin, harnessCliSource(air, connector), "utf8");
  chmodSync(bin, 0o755);
  // The CLI is CommonJS whatever package.json a harness home sits under.
  writeFileSync(join(out, "bin", "package.json"), `${JSON.stringify({ type: "commonjs" })}\n`);

  const manifest = {
    schemaVersion: 1,
    connector,
    service: { id: air.service.id, version: air.service.version },
    bundleHash: hash,
    bundle_hash: search.index.bundle_hash,
    icon: search.index.icon,
    gateway: { urlEnv: "ANVIL_GATEWAY_URL", tokenFileEnv: "ANVIL_GATEWAY_TOKEN_FILE" },
    entrypoints: {
      skill: "SKILL.md",
      search: "search.json",
      cli: `bin/${connector}`,
      python: `python/${pythonPackage}`,
      typescript: "typescript/src/index.ts",
    },
    requires: {
      cli: "node >= 18",
      python: "python >= 3.9 (standard library only)",
      typescript: "a TypeScript 5 build (tsc) or a runtime that strips types; node >= 18 for fetch",
    },
    operations: harnessOperations(air).map((op) => {
      const operation = air.operations.find((o) => o.id === op.id) as Operation;
      const undo = declaredUndo(operation);
      return {
        id: op.id,
        tool: `${connector}__${op.tool}`,
        cli: `${connector} ${op.command.join(" ")}`,
        effect: op.effect,
        effect_class: effectClassOf(operation),
        ...(undo ? { undo: { kind: undo.kind, operation: undo.operation } } : {}),
        ...(operation.effect.draft ? { draft: true } : {}),
        confirm: op.confirm.required,
      };
    }),
  };
  writeFileSync(join(out, "harness.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  io.out(
    `Packaged connector '${connector}' (${approved.length} operation(s), gateway mode) to ${out}.`,
  );
  return 0;
}

/** Parse a grant file: a JSON array of entries, or `{ "grants": [...] }`. */
async function readGrantFile(path: string): Promise<GrantEntry[] | undefined> {
  const { parseGrants } = await import("@anvil/runtime");
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    raw =
      (raw as { grants?: unknown; by_grants?: unknown }).grants ??
      (raw as { by_grants?: unknown }).by_grants;
  }
  return parseGrants(raw);
}

async function runConnectorsIndex(
  bundles: string[],
  opts: { grants: string; out: string; skillsRoot?: string; workspace?: string },
  io: CliIO,
): Promise<number> {
  const grants = await readGrantFile(opts.grants);
  if (!grants) {
    io.err(
      `anvil: ${opts.grants} is not a grant: expected a JSON array of {connector, operations, mode} entries.`,
    );
    return 1;
  }
  const out = resolve(opts.out);
  const skillsRoot = resolve(opts.skillsRoot ?? dirname(out));
  const entries: string[] = [];
  const seen = new Set<string>();
  for (const bundle of bundles) {
    let air: AirDocument;
    let bundleDir: string;
    try {
      const { resolveBundleDir } = await import("@anvil/generators");
      bundleDir = resolveBundleDir(bundle);
      air = await loadBundleAir(bundleDir);
    } catch (error) {
      io.err(`anvil: ${bundle} is not a compiled bundle: ${(error as Error).message}`);
      return 1;
    }
    const connector = await servedConnectorId(bundleDir, opts.workspace);
    if (connector === undefined) return notServed(io, bundle, opts.workspace as string);
    const granted = grants.filter((entry) => entry.connector === connector);
    if (granted.length === 0 || seen.has(connector)) continue;
    seen.add(connector);
    const title = air.service.displayName ?? air.service.id;
    const access = granted
      .map(
        (entry) =>
          `${entry.mode}${entry.operations.join(",") === "*" ? "" : ` (${entry.operations.join(", ")})`}${entry.account ? `, account ${entry.account}` : ""}`,
      )
      .join("; ");
    const skillPath = relative(dirname(out), join(skillsRoot, connector, "SKILL.md")) || "SKILL.md";
    entries.push(
      [
        `## ${connector} — ${title}`,
        "",
        `- **For:** ${servicePurpose(air)}`,
        `- **Use when:** a task needs ${title}: ${capabilityLine(air)}.`,
        `- **Granted:** ${access}`,
        `- **Icon:** ${air.service.icon === undefined ? "none" : `\`${air.service.icon}\``}`,
        `- **Skill:** \`${skillPath.split("\\").join("/")}\` (CLI: \`${connector}/bin/${connector}\`)`,
      ].join("\n"),
    );
  }
  const granted = entries.length;
  const composite = join(skillsRoot, COMPOSE_DIR_NAME, "SKILL.md");
  if (entries.length > 1 && existsSync(composite)) {
    const path = (relative(dirname(out), composite) || "SKILL.md").split("\\").join("/");
    entries.push(
      [
        "## Spanning connectors",
        "",
        "- **Use when:** one task reads from one connector and acts in another.",
        `- **Skill:** \`${path}\` — one client for every connector above, and flows: a DAG of their calls you can plan, validate and dry-run before anything is sent.`,
      ].join("\n"),
    );
  }
  const text = `# Connectors

These connectors are granted to this branch. Each one is called through the
Anvil gateway (\`ANVIL_GATEWAY_URL\`, \`ANVIL_GATEWAY_TOKEN_FILE\` are set); never
look for upstream credentials. Open a connector's \`SKILL.md\` only when a task
needs it.

${entries.length > 0 ? entries.join("\n\n") : "_No connectors are granted to this branch._"}
`;
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, text, "utf8");
  io.out(
    `Wrote ${out} (${granted} granted connector(s)${entries.length > granted ? ", with the composite" : ""}).`,
  );
  return 0;
}

/** Module specifier from `<composite>/typescript/src` to a file, posix-style. */
function moduleSpecifier(fromDir: string, file: string): string {
  const rel = relative(fromDir, file).split("\\").join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

async function runConnectorsCompose(
  bundles: string[],
  opts: { out: string; skillsRoot?: string; workspace?: string; layout: string },
  io: CliIO,
): Promise<number> {
  if (opts.layout !== "harness" && opts.layout !== "bundle") {
    io.err(`anvil: --layout is harness or bundle, not '${opts.layout}'.`);
    return 1;
  }
  const { generateComposite, harnessBundleHash, resolveBundleDir, COMPOSE_DIR } = await import(
    "@anvil/generators"
  );
  const out = resolve(opts.out);
  const skillsRoot = resolve(opts.skillsRoot ?? dirname(out));
  const tsDir = join(out, "typescript", "src");
  const sources: Parameters<typeof generateComposite>[0][number][] = [];
  for (const bundle of bundles) {
    let bundleDir: string;
    let air: AirDocument;
    try {
      bundleDir = resolveBundleDir(bundle);
      air = await loadBundleAir(bundleDir);
    } catch (error) {
      io.err(`anvil: ${bundle} is not a compiled bundle: ${(error as Error).message}`);
      return 1;
    }
    const connector = await servedConnectorId(bundleDir, opts.workspace);
    if (connector === undefined) return notServed(io, bundle, opts.workspace as string);
    if (connector === COMPOSE_DIR) {
      io.err(`anvil: connector id '${COMPOSE_DIR}' is reserved for the composite itself.`);
      return 1;
    }
    if (callable(air).length === 0) {
      io.err(`anvil: ${bundle} has no approved, callable operations; there is nothing to compose.`);
      return 1;
    }
    const sdkBase =
      opts.layout === "harness" ? join(skillsRoot, connector) : join(bundleDir, "sdk");
    if (opts.layout === "harness") {
      // Branchyard may reuse a cached package. The SDK embeds the connector
      // even when two accounts share a byte-identical source bundle.
      const manifest = join(sdkBase, "harness.json");
      if (!existsSync(manifest)) {
        io.err(
          `anvil: ${sdkBase} is not a harness package; run \`anvil package harness ${bundle} --out ${sdkBase}\` first, or pass --skills-root.`,
        );
        return 1;
      }
      try {
        const packaged = JSON.parse(readFileSync(manifest, "utf8"));
        const hash = harnessBundleHash(bundleDir);
        if (
          packaged?.connector !== connector ||
          packaged.bundleHash !== hash ||
          (packaged.bundle_hash !== undefined && packaged.bundle_hash !== `sha256:${hash}`)
        ) {
          io.err(
            `anvil: ${manifest} does not match connector '${connector}' and its current bundle. Rebuild the harness package before composing.`,
          );
          return 1;
        }
      } catch (error) {
        io.err(
          `anvil: cannot verify the harness package for '${connector}': ${(error as Error).message}`,
        );
        return 1;
      }
    }
    sources.push({
      connector,
      air,
      pythonPath: relative(out, join(sdkBase, "python")).split("\\").join("/") || ".",
      typescriptImport: moduleSpecifier(tsDir, join(sdkBase, "typescript", "src", "index.js")),
    });
  }
  let files: Record<string, string>;
  try {
    files = generateComposite(sources);
  } catch (error) {
    io.err(`anvil: ${(error as Error).message}`);
    return 1;
  }
  if (existsSync(out)) {
    const entries = readdirSync(out);
    if (entries.length > 0 && !entries.includes("compose.json")) {
      io.err(
        `anvil: ${out} exists and is not a composite; refusing to replace it. Choose an empty or new --out.`,
      );
      return 1;
    }
    rmSync(out, { recursive: true, force: true });
  }
  for (const [path, text] of Object.entries(files)) {
    const target = join(out, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text, "utf8");
  }
  io.out(
    `Composed ${sources.length} connector(s) (${sources.map((s) => s.connector).join(", ")}) to ${out}.`,
  );
  return 0;
}
