import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { runAnvilCli } from "./anvil-cli.js";
import { bufferIO } from "./io.js";
import { createAnvilProgram, VERSION } from "./program.js";

/**
 * The Commander migration contract: the tree is the single owner of grammar
 * and help, parsing is strict (unknown options/commands are rejected), and the
 * embedding API returns deterministic exit codes without ever terminating the
 * process. `anvil run` is the deliberate exception — its remainder passes
 * through to the generated tool CLI untouched (covered in cli.test.ts too).
 */

const examples = fileURLToPath(new URL("../../../examples/payments/", import.meta.url));

/** One compiled payments bundle shared by the option-validation tests. */
let bundle: string;
beforeAll(async () => {
  bundle = mkdtempSync(join(tmpdir(), "anvil-program-"));
  const code = await runAnvilCli(
    [
      "compile",
      join(examples, "openapi.yaml"),
      // The manifest approves the operations; the run pass-through tests below
      // need an approved op — the tool engine exposes only the approved surface.
      "--manifest",
      join(examples, "anvil.yaml"),
      "--service",
      "payments",
      "--out",
      bundle,
      "--root",
      bundle,
    ],
    { io: bufferIO() },
  );
  expect(code).toBe(0);
  return () => rmSync(bundle, { recursive: true, force: true });
});

async function anvil(...argv: string[]) {
  const io = bufferIO();
  const code = await runAnvilCli(argv, { io });
  return { code, io };
}

describe("root help", () => {
  it("is concise and lists the commands in lifecycle order", async () => {
    const { code, io } = await anvil("--help");
    expect(code).toBe(0);
    const lifecycle = [
      "source",
      "agentify",
      "compile",
      "schema",
      "inspect",
      "assess",
      "capability",
      "refine",
      "case",
      "enrich",
      "enrich-sources",
      "approve",
      "rollback",
      "console",
      "lint",
      "build",
      "target",
      "deploy",
      "certify",
      "publish",
      "sync",
      "drift",
      "run",
      "serve",
      "package",
      "skill",
    ];
    const text = io.text();
    let last = -1;
    for (const name of lifecycle) {
      const at = text.search(new RegExp(`^  ${name} `, "m"));
      expect(at, `${name} missing from root help`).toBeGreaterThan(last);
      last = at;
    }
    // Concise: one summary line per command, no long descriptions or options.
    // The bound carries headroom for new commands (each adds one line); a
    // multi-line description leaking into root help would still trip it.
    // Re-baselined when `anvil disclosure` landed and the previous headroom ran
    // out. Raise it by the number of commands you added, deliberately — the
    // point of the bound is that a description leaking into root help costs
    // many lines at once, not that the command list can never grow. Raised
    // 52 -> 53 when `anvil console` landed (one command, one line). Raised
    // 53 -> 54 when `anvil auth` landed (one command, one line). Raised
    // 54 -> 55 when `anvil evals` landed (one command, one line).
    // 55 -> 56 when `anvil fuzz` landed (one command, one line).
    // 56 -> 57 when `anvil schema` landed (one command, one line).
    // 57 -> 58 when `anvil rollback` landed (one command, one line).
    // 58 -> 72 when the commands were grouped and the help gained a quick start.
    // 72 -> 74 when `anvil connect` and `anvil connectors` landed (two commands, two lines).
    // 74 -> 76 when `anvil install` and `anvil capabilities` landed (two commands, two lines).
    expect(text.split("\n").length).toBeLessThan(76);
    expect(text).not.toContain("--manifest");
  });

  it("includes help groups and quick start", async () => {
    const { code, io } = await anvil("--help");
    expect(code).toBe(0);
    const text = io.text();

    // Check for help group headings
    for (const group of ["Start:", "Review:", "Build:", "Verify:", "Ship and operate:"]) {
      expect(text).toContain(`\n${group}\n`);
    }

    // Check for quick start section
    expect(text).toContain("Quick start:");
    expect(text).toContain("anvil agentify examples/payments/openapi.yaml --out ./payments");
    expect(text).toContain("anvil inspect ./payments");
    expect(text).toContain("anvil console ./payments");
  });

  it("no args prints root help on stdout and exits 0", async () => {
    const io = bufferIO();
    expect(await runAnvilCli([], { io })).toBe(0);
    expect(io.stdout.join("\n")).toContain("Usage: anvil");
    expect(io.stderr).toEqual([]);
  });

  it("prints the version for --version and the `version` spelling", async () => {
    const dash = await anvil("--version");
    expect(dash.code).toBe(0);
    expect(dash.io.stdout.join("")).toBe(VERSION);
    const word = await anvil("version");
    expect(word.code).toBe(0);
    expect(word.io.stdout.join("")).toBe(VERSION);
  });
});

describe("nested help shows only local subcommands and options", () => {
  it("`anvil source --help` lists source subcommands, not siblings", async () => {
    const { code, io } = await anvil("source", "--help");
    expect(code).toBe(0);
    expect(io.text()).toContain("Usage: anvil source");
    for (const sub of ["add", "list", "show", "validate"]) {
      expect(io.text()).toMatch(new RegExp(`^  ${sub}`, "m"));
    }
    expect(io.text()).not.toContain("agentify");
    expect(io.text()).not.toContain("certify");
  });

  it("`anvil assess --help` shows its own options with the enum choices", async () => {
    const { code, io } = await anvil("assess", "--help");
    expect(code).toBe(0);
    expect(io.text()).toContain("--check");
    expect(io.text()).toContain("--fail-on <disposition>");
    expect(io.text()).toContain('"blocked", "human-decision"');
    // A sibling's option never leaks into this command's help.
    expect(io.text()).not.toContain("--sources");
  });

  it("leaf help works at depth two (`anvil case add-evidence --help`)", async () => {
    const { code, io } = await anvil("case", "add-evidence", "--help");
    expect(code).toBe(0);
    expect(io.text()).toContain("--predicate <predicate>");
    expect(io.text()).toContain("--lines <range>");
    expect(io.text()).not.toContain("synthesize");
  });
});

describe("strict parsing", () => {
  it("rejects an unknown option with a non-zero code and a message via CliIO", async () => {
    const { code, io } = await anvil("inspect", bundle, "--frobnicate");
    expect(code).toBe(1);
    expect(io.stderr.join("\n")).toContain("unknown option '--frobnicate'");
  });

  it("rejects an unknown command, suggesting the nearest name", async () => {
    const { code, io } = await anvil("compil");
    expect(code).toBe(1);
    expect(io.stderr.join("\n")).toContain("unknown command 'compil'");
    expect(io.stderr.join("\n")).toContain("compile"); // Commander's suggestion
  });

  it("enforces a required option (`enrich --sources`)", async () => {
    const { code, io } = await anvil("enrich", bundle);
    expect(code).toBe(1);
    expect(io.stderr.join("\n")).toContain("required option '--sources <file>' not specified");
  });

  it("validates enum options (`assess --fail-on`)", async () => {
    const { code, io } = await anvil("assess", bundle, "--check", "--fail-on", "everything");
    expect(code).toBe(1);
    expect(io.stderr.join("\n")).toContain("Allowed choices are blocked, human-decision");
  });

  it("validates enum options (`publish --target`)", async () => {
    const { code, io } = await anvil("publish", bundle, "--target", "mainframe");
    expect(code).toBe(1);
    expect(io.stderr.join("\n")).toContain("Allowed choices are cloud-run");
  });

  it("rejects excess arguments on a fixed-arity command", async () => {
    const { code, io } = await anvil("lint", bundle, "extra");
    expect(code).toBe(1);
    expect(io.stderr.join("\n")).toContain("too many arguments");
  });

  it("rejects conflicting options (`capability show --json --operations`)", async () => {
    const { code, io } = await anvil(
      "capability",
      "show",
      bundle,
      "payments.refunds",
      "--json",
      "--operations",
    );
    expect(code).toBe(1);
    expect(io.stderr.join("\n")).toContain("cannot be used with option");
  });

  it("command-local options do not leak to siblings", async () => {
    // --fail-on belongs to assess; inspect must reject it.
    const { code, io } = await anvil("inspect", bundle, "--fail-on", "blocked");
    expect(code).toBe(1);
    expect(io.stderr.join("\n")).toContain("unknown option '--fail-on'");
  });
});

describe("embedding contract", () => {
  it("returns codes instead of exiting, even for Commander-detected errors", async () => {
    // If Commander called process.exit, vitest would die here; reaching the
    // assertions is the proof. exitOverride + the CommanderError mapping.
    expect(await runAnvilCli(["definitely-not-a-command"], { io: bufferIO() })).toBe(1);
    expect(await runAnvilCli(["--help"], { io: bufferIO() })).toBe(0);
    expect(await runAnvilCli(["--version"], { io: bufferIO() })).toBe(0);
  });

  it("maps action exceptions to `anvil: <message>` and exit 1", async () => {
    const io = bufferIO();
    expect(await runAnvilCli(["lint", "/nope/definitely/missing"], { io })).toBe(1);
    expect(io.stderr.join("\n")).toContain("anvil:");
  });

  it("names a missing path instead of printing Node's errno text", async () => {
    const io = bufferIO();
    expect(await runAnvilCli(["inspect", "/nonexistent"], { io })).toBe(1);
    const stderr = io.stderr.join("\n");
    expect(stderr).toBe("anvil: no such file or directory: /nonexistent");
    expect(stderr).not.toContain("ENOENT");
  });

  it("createAnvilProgram exposes the tree for embedding and reflection", () => {
    const program = createAnvilProgram({ io: bufferIO() });
    expect(program.name()).toBe("anvil");
    const names = program.commands.map((c) => c.name());
    expect(names).toContain("compile");
    expect(names).toContain("skill");
  });
});

describe("run pass-through", () => {
  it("prints local run help when no bundle coordinate is supplied", async () => {
    for (const flag of ["--help", "-h"]) {
      const { code, io } = await anvil("run", flag);
      expect(code).toBe(0);
      expect(io.text()).toContain("Usage: anvil run");
      expect(io.text()).toContain("generated bundle directory or air.yaml");
      expect(io.text()).toMatch(/--mcp-token-env\s+<NAME>/);
      expect(io.text()).toMatch(/--mcp\s+<https-url>/);
      expect(io.text()).not.toContain("ENOENT");
    }
  });

  it("forwards --help after the positionals to the tool engine, not Commander", async () => {
    const { code, io } = await anvil("run", bundle, "refunds", "create", "--help");
    expect(code).toBe(0);
    // The generated tool's contract help, not the anvil builder help.
    expect(io.text()).toContain("payments refunds create");
    expect(io.text()).not.toContain(createAnvilProgram().description());
  });

  it("forwards unknown tool flags verbatim (--schema)", async () => {
    const { code, io } = await anvil("run", bundle, "refunds", "create", "--schema");
    expect(code).toBe(0);
    const schema = JSON.parse(io.stdout.join("\n"));
    expect(schema.required).toContain("payment_id");
  });

  it("resolves the local MCP server beside a direct air.yaml coordinate", async () => {
    let serverPath: string | undefined;
    const io = bufferIO();
    const code = await runAnvilCli(
      [
        "run",
        join(bundle, "air.yaml"),
        "customers",
        "get",
        "--customer-id",
        "cus_123",
        "--dry-run",
        "--mcp",
        "stdio",
      ],
      {
        io,
        mcpConnect: async (_target, deps) => {
          serverPath = deps.mcpServerPath;
          return {
            async callTool() {
              return { content: [{ type: "text", text: '{"method":"GET"}' }] };
            },
            async close() {},
          };
        },
      },
    );
    expect(code, io.text()).toBe(0);
    expect(serverPath).toBe(join(bundle, "mcp", "server.js"));
  });
});

describe("drift usage errors", () => {
  it("missing drift id is a Commander usage error", async () => {
    const { code, io } = await anvil("drift", "show");
    expect(code).toBe(1);
    expect(io.stderr.join("\n")).toContain("missing required argument 'id'");
  });
});
