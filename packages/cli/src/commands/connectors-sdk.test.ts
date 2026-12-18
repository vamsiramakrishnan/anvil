import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateMcpSdk, MCP_SDK_HEADER } from "@anvil/generators";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAnvilCli } from "../anvil-cli.js";
import { bufferIO } from "../io.js";

const lookup = {
  name: "eu__lookup",
  description: "*/ invalid code; secret text",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
      'x"; throw new Error(); //<': { type: "number" },
    },
    required: ["id"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: { amount: { type: "integer" } },
    required: ["amount"],
  },
};
const snapshot = {
  version: 1,
  access_point: "finance",
  catalog: "a".repeat(64),
  tools: [lookup, { ...lookup, name: "us-west__lookup" }],
};

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "anvil-connector-sdk-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function generate(catalog: string, out = "-") {
  const file = join(root, "catalog.json");
  writeFileSync(file, catalog);
  const io = bufferIO();
  const code = await runAnvilCli(["connectors", "sdk", "--catalog", file, "--out", out], { io });
  return { code, io };
}

describe("anvil connectors sdk", () => {
  it("compiles checked calls to one host runner with exact routing and a pinned catalog", () => {
    const source = generateMcpSdk(snapshot);
    expect(source).toBe(generateMcpSdk({ ...snapshot, tools: [...snapshot.tools].reverse() }));
    expect(source).not.toContain("secret text");
    expect(source).not.toContain("https://");
    writeFileSync(join(root, "team.ts"), source);
    writeFileSync(
      join(root, "use.ts"),
      `
import { createClient, catalog, accessPoint } from "./team";
const requests: unknown[] = [];
const tools = createClient(async (request) => {
  requests.push(request);
  return { value: {content: [], structuredContent: {amount: 31}}, catalog };
});
async function verify() {
  if (false) {
    // @ts-expect-error missing a required input
    await tools.eu.lookup({});
    // @ts-expect-error invalid array item
    await tools.eu.lookup({id:"42", tags: [false]});
    // @ts-expect-error unknown tool
    await tools.eu.delete({id:"42"});
  }
  const payment = await tools.eu.lookup({id:"42"});
  const amount: number | undefined = payment.structuredContent?.amount;
  await tools["us-west"].lookup({id: String(amount)});
  const stale = createClient(async () => ({value:{content:[]}, catalog:"changed"}));
  const rejected = await stale.eu.lookup({id:"42"}).then(() => false, () => true);
  console.log(JSON.stringify({requests, accessPoint, rejected}));
}
verify();
`,
    );
    const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
    execFileSync(
      process.execPath,
      [tsc, "--strict", "--skipLibCheck", "--target", "es2022", "--module", "commonjs", "use.ts"],
      { cwd: root },
    );
    const output = execFileSync(process.execPath, ["use.js"], { cwd: root, encoding: "utf8" });
    expect(JSON.parse(output)).toEqual({
      requests: [
        { source: 'call("eu__lookup", input)', input: { id: "42" }, catalog: snapshot.catalog },
        {
          source: 'call("us-west__lookup", input)',
          input: { id: "31" },
          catalog: snapshot.catalog,
        },
      ],
      accessPoint: "finance",
      rejected: true,
    });
  });

  it("writes only TypeScript on stdout and replaces only an owned file", async () => {
    const raw = JSON.stringify(snapshot);
    const result = await generate(raw);
    expect(result.code, result.io.text()).toBe(0);
    expect(result.io.stderr).toEqual([]);
    const out = join(root, "team.ts");
    expect((await generate(raw, out)).code).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(`${result.io.stdout[0]}\n`);
    expect((await generate(JSON.stringify({ ...snapshot, tools: [] }), out)).code).toBe(0);
    expect(readFileSync(out, "utf8")).not.toContain("lookup");
    writeFileSync(out, "// handwritten");
    expect((await generate(raw, out)).code).toBe(1);
    expect(readFileSync(out, "utf8")).toBe("// handwritten");
    const link = join(root, "link.ts");
    symlinkSync(out, link);
    expect((await generate(raw, link)).code).toBe(1);
  });

  it("never truncates a previous SDK or relays invalid catalog bytes", async () => {
    const out = join(root, "team.ts");
    const previous = `${MCP_SDK_HEADER}\n// working`;
    writeFileSync(out, previous);
    for (const input of [
      "{secret",
      " ".repeat((8 << 20) + 1),
      JSON.stringify({ ...snapshot, partial: true }),
    ]) {
      const result = await generate(input, out);
      expect(result.code).toBe(1);
      expect(result.io.text()).not.toContain("secret");
      expect(readFileSync(out, "utf8")).toBe(previous);
    }
  });

  it.each([
    { version: 2 },
    { catalog: "bad" },
    { access_point: ".." },
    { tools: [lookup, lookup] },
    { tools: [{ ...lookup, name: "not-qualified" }] },
    { tools: [{ ...lookup, name: "aiplex_memory__get" }] },
    { tools: [{ ...lookup, name: 'eu__x"); invalid()' }] },
    { tools: [{ ...lookup, inputSchema: { type: "string" } }] },
    { tools: [{ ...lookup, outputSchema: { type: "array" } }] },
    { tools: [{ ...lookup, inputSchema: { type: "object", required: "id" } }] },
    { tools: [{ ...lookup, token: "secret" }] },
    { tools: Array(2001).fill(lookup) },
  ])("rejects malformed or ambiguous input %#", (patch) => {
    expect(() => generateMcpSdk({ ...snapshot, ...patch })).toThrow();
  });
});
