import { createReadStream, lstatSync, readFileSync } from "node:fs";
import { writeFileAtomic } from "@anvil/air/fs";
import type { Command } from "commander";
import type { CommandContext } from "./context.js";

const maxBytes = 8 << 20;
const maxSourceBytes = 32 << 20;

async function readCatalog(source: string): Promise<unknown> {
  const stream = source === "-" ? process.stdin : createReadStream(source);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buf = Buffer.from(chunk);
    size += buf.length;
    if (size > maxBytes) throw new Error("AIPlex catalog exceeds 8 MiB.");
    chunks.push(buf);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new Error("Expected a UTF-8 JSON catalog from AIPlex.");
  }
}

export function registerConnectorSdk(parent: Command, ctx: CommandContext): void {
  parent
    .command("sdk")
    .summary("Generate one typed TypeScript client for the read tools in an AIPlex catalog.")
    .description(
      "Compile locally. Pass the generated client a runner for aiplex mcp code. Use - for stdin or stdout.",
    )
    .requiredOption("--catalog <file>", "AIPlex catalog JSON or -")
    .requiredOption("--out <file>", "generated .ts file or -")
    .action(async (opts: { catalog: string; out: string }) => {
      const { generateMcpSdk, MCP_SDK_HEADER } = await import("@anvil/generators");
      const source = generateMcpSdk(await readCatalog(opts.catalog));
      if (Buffer.byteLength(source) > maxSourceBytes) throw new Error("SDK exceeds 32 MiB.");
      if (opts.out === "-") {
        ctx.io.out(source.trimEnd());
        return;
      }
      if (!opts.out.endsWith(".ts")) throw new Error("Choose a .ts file or --out -.");
      const existing = lstatSync(opts.out, { throwIfNoEntry: false });
      if (existing) {
        if (!existing.isFile() || existing.size > maxSourceBytes)
          throw new Error("Choose a regular SDK file.");
        const prior = readFileSync(opts.out, "utf8");
        if (prior === source) return;
        if (!prior.startsWith(`${MCP_SDK_HEADER}\n`))
          throw new Error("Refusing to replace a file Anvil did not generate.");
      }
      writeFileAtomic(opts.out, source, { mode: 0o600, dirMode: 0o700 });
    });
}
