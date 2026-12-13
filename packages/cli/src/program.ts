import { Command } from "commander";
import { buildIdentity } from "./build-identity.js";
import { registerAdopt } from "./commands/adopt.js";
import { registerAgentify } from "./commands/agentify.js";
import { registerApprove } from "./commands/approve.js";
import { registerAssess } from "./commands/assess.js";
import { registerAuth } from "./commands/auth.js";
import { registerBenchmark } from "./commands/benchmark.js";
import { registerBuild } from "./commands/build.js";
import { registerCapabilities } from "./commands/capabilities.js";
import { registerCapability } from "./commands/capability/capability.js";
import { registerCase } from "./commands/case.js";
import { registerCertify } from "./commands/certify.js";
import { registerCompile } from "./commands/compile.js";
import { registerConformance } from "./commands/conformance.js";
import { registerConnect } from "./commands/connect.js";
import { registerConsole } from "./commands/console.js";
import type { AnvilCliDeps, CommandContext } from "./commands/context.js";
import { registerDeploy } from "./commands/deploy.js";
import { registerDisclosure } from "./commands/disclosure.js";
import { registerDistill } from "./commands/distill.js";
import { registerDrift } from "./commands/drift.js";
import { registerEnrich } from "./commands/enrich.js";
import { registerEstate } from "./commands/estate/estate.js";
import { registerEvals } from "./commands/evals.js";
import { registerFuzz } from "./commands/fuzz.js";
import { registerConnectors } from "./commands/harness-package.js";
import { registerInspect } from "./commands/inspect.js";
import { registerInstall } from "./commands/install.js";
import { registerJob } from "./commands/job.js";
import { registerLegacy } from "./commands/legacy/legacy.js";
import { registerLint } from "./commands/lint.js";
import { registerObserve } from "./commands/observe.js";
import { registerPack } from "./commands/pack.js";
import { registerPackage } from "./commands/package.js";
import { registerPublish } from "./commands/publish.js";
import { registerRefine } from "./commands/refine.js";
import { registerReview } from "./commands/review.js";
import { registerRollback } from "./commands/rollback.js";
import { registerRun } from "./commands/run.js";
import { registerSchema } from "./commands/schema.js";
import { registerSdk } from "./commands/sdk.js";
import { registerSelftest } from "./commands/selftest.js";
import { registerServe } from "./commands/serve.js";
import { registerSimulate } from "./commands/simulate.js";
import { registerSkill } from "./commands/skill.js";
import { registerSource } from "./commands/source.js";
import { registerSources } from "./commands/sources.js";
import { registerStatus } from "./commands/status.js";
import { registerSync } from "./commands/sync.js";
import { registerTarget } from "./commands/target/target.js";
import { processIO } from "./io.js";

export const VERSION = "0.1.0";

/** The per-program context, so `runAnvilCli` can read the exit code back after parsing. */
const CONTEXTS = new WeakMap<Command, CommandContext>();

/**
 * Build the `anvil` command tree. Commander is the single owner of every
 * command's path, arguments, options, summary, long description, and help;
 * actions carry only business logic and record their exit code in the
 * program's context — nothing here ever calls process.exit (exitOverride), and
 * all output flows through the injected CliIO (configureOutput).
 *
 * Commands register in lifecycle order — the order an operator meets them —
 * and root help lists them the same way.
 */
export function createAnvilProgram(deps: AnvilCliDeps = {}): Command {
  const io = deps.io ?? processIO;
  const ctx: CommandContext = { io, deps, code: 0 };

  const program = new Command("anvil");
  program
    .description("Make legacy APIs agent-ready. Expose one call or build an action across systems.")
    .version(
      VERSION,
      "-V, --version",
      "output the version number (with --json: the version, build commit, and content digest)",
    )
    // Positional options let `anvil run` pass its tool flags through untouched.
    .enablePositionalOptions()
    .exitOverride()
    .showSuggestionAfterError(true)
    .configureOutput({
      writeOut: (s) => io.out(trimTrailingNewline(s)),
      writeErr: (s) => io.err(trimTrailingNewline(s)),
    })
    .addHelpText(
      "after",
      "\nQuick start:\n  anvil agentify examples/payments/openapi.yaml --out ./payments\n  anvil inspect ./payments\n  anvil console ./payments\n\nRun `anvil <command> --help` for usage.\nGenerate a CLI, an MCP server, a skill and typed SDKs from reviewed contracts.",
    );

  // Lifecycle order: discovery → review → quality → gates → operations.
  // Within "gates": target/deploy sit BEFORE certify/selftest/conformance/
  // simulate/publish because target and idempotency-store artifacts are
  // deployment inputs that become part of what `certify` hashes (see
  // skills/anvil/SKILL.md's numbered loop, steps 6-8) — generating them
  // after certify would list them in an order a user can't actually follow.
  program.commandsGroup("Start:");
  registerSource(program, ctx);
  registerAgentify(program, ctx);
  registerAdopt(program, ctx);
  registerCompile(program, ctx);
  // The manifest schema sits beside compile: it describes the file compile reads.
  registerSchema(program, ctx);
  registerCapabilities(program, ctx);
  program.commandsGroup("Review:");
  registerStatus(program, ctx);
  registerInspect(program, ctx);
  registerAssess(program, ctx);
  registerDistill(program, ctx);
  registerCapability(program, ctx);
  registerRefine(program, ctx);
  registerCase(program, ctx);
  registerEnrich(program, ctx);
  registerEstate(program, ctx);
  registerLegacy(program, ctx);
  registerSources(program, ctx);
  registerApprove(program, ctx);
  // Undo the step above: every decision retains the generation it replaced.
  registerRollback(program, ctx);
  // The console is the browser form of the review step just above it: it
  // approves through the same functions `approve` and `capability` call.
  registerConsole(program, ctx);
  registerLint(program, ctx);
  program.commandsGroup("Build:");
  registerBuild(program, ctx);
  registerSdk(program, ctx);
  registerReview(program, ctx);
  registerTarget(program, ctx);
  registerDeploy(program, ctx);
  program.commandsGroup("Verify:");
  registerCertify(program, ctx);
  registerSelftest(program, ctx);
  registerConformance(program, ctx);
  registerFuzz(program, ctx);
  registerObserve(program, ctx);
  registerBenchmark(program, ctx);
  registerSimulate(program, ctx);
  registerDisclosure(program, ctx);
  registerEvals(program, ctx);
  registerPack(program, ctx);
  program.commandsGroup("Ship and operate:");
  registerPublish(program, ctx);
  registerSync(program, ctx);
  registerDrift(program, ctx);
  registerRun(program, ctx);
  registerJob(program, ctx);
  registerAuth(program, ctx);
  registerServe(program, ctx);
  registerConnect(program, ctx);
  registerPackage(program, ctx);
  registerConnectors(program, ctx);
  registerInstall(program, ctx);
  registerSkill(program, ctx);
  // Commander's own `help [command]` joins the group a newcomer reads first.
  program.commandsGroup("Start:").helpCommand(true);

  // `anvil version` (the positional spelling of --version) stays supported but
  // hidden — it is an alias, not a lifecycle step.
  program
    .command("version", { hidden: true })
    .summary("Print the anvil version.")
    .option("--json", "print the version, build commit, and content digest as JSON")
    .action((opts: { json?: boolean }) => {
      io.out(opts.json ? JSON.stringify(buildIdentity(VERSION), null, 2) : VERSION);
    });

  CONTEXTS.set(program, ctx);
  return program;
}

/** The exit code the last executed action recorded (0 when no action ran). */
export function programExitCode(program: Command): number {
  return CONTEXTS.get(program)?.code ?? 0;
}

/** CliIO appends its own newline; strip Commander's so output stays line-shaped. */
function trimTrailingNewline(s: string): string {
  return s.endsWith("\n") ? s.slice(0, -1) : s;
}
