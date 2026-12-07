import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@anvil/compiler";
import { generateBundle, writeBundle } from "@anvil/generators";
import { afterEach, describe, expect, it } from "vitest";

const SPEC = `openapi: 3.0.3
info: { title: Orders, version: 1.0.0 }
servers:
  - url: http://127.0.0.1:1
paths:
  /orders:
    get:
      operationId: listOrders
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  items: { type: array, items: { type: string } }
    post:
      operationId: createOrder
      responses:
        "201":
          description: created
          content:
            application/json:
              schema:
                type: object
                properties:
                  id: { type: string }
`;

const MUTATION_MANIFEST = `operations:
  listOrders: { state: approved }
  createOrder:
    state: approved
    idempotency: { strategy: natural }
`;

const READONLY_MANIFEST = `operations:
  listOrders: { state: approved }
`;

const dirs: string[] = [];
const procs: ChildProcess[] = [];

afterEach(() => {
  for (const child of procs.splice(0)) {
    try {
      child.kill("SIGKILL");
    } catch {
      // already exited
    }
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("could not allocate ephemeral port")));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

async function buildBundle(manifest: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "anvil-observer-mem-"));
  dirs.push(dir);
  const air = await compile({ spec: SPEC, manifest, serviceId: "orders" });
  writeBundle(dir, generateBundle(air));
  return dir;
}

function cleanEnv(overrides: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ANVIL_ENV;
  delete env.ANVIL_OTEL_EXPORTER;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

async function waitForExit(child: ChildProcess): Promise<{ code: number | null; stderr: string }> {
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const code = await new Promise<number | null>((resolve) => {
    child.once("exit", (exitCode) => resolve(exitCode));
  });
  return { code, stderr };
}

async function startServer(
  bundleDir: string,
  envOverrides: Record<string, string | undefined>,
): Promise<{ base: string; child: ChildProcess }> {
  const port = await freePort();
  const child = spawn(process.execPath, [join(bundleDir, "deploy", "runtime", "server.js")], {
    env: cleanEnv({ PORT: String(port), ANVIL_ALLOWED_HOSTS: "127.0.0.1", ...envOverrides }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  procs.push(child);
  let stderr = "";
  await new Promise<void>((resolve, reject) => {
    const onErr = (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.includes("listening")) {
        cleanup();
        resolve();
      }
    };
    const onExit = (code: number | null) => {
      cleanup();
      reject(new Error(`server exited early (${code}): ${stderr}`));
    };
    const cleanup = () => {
      child.stderr?.off("data", onErr);
      child.off("exit", onExit);
    };
    child.stderr?.on("data", onErr);
    child.once("exit", onExit);
  });
  return { base: `http://127.0.0.1:${port}`, child };
}

describe("deploy/runtime/server.js memory observer guard and /metrics", () => {
  it("refuses to start with memory exporter when ANVIL_ENV is unset or prod and bundle has approved mutations", async () => {
    const bundleDir = await buildBundle(MUTATION_MANIFEST);
    for (const envOverrides of [{}, { ANVIL_ENV: "prod" }]) {
      const port = await freePort();
      const child = spawn(process.execPath, [join(bundleDir, "deploy", "runtime", "server.js")], {
        env: cleanEnv({ PORT: String(port), ...envOverrides }),
        stdio: ["ignore", "ignore", "pipe"],
      });
      procs.push(child);
      const result = await waitForExit(child);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("ANVIL_OTEL_EXPORTER");
      expect(result.stderr).toContain("runtime/memory_exporter_refused");
    }
  }, 30_000);

  it("starts in dev with approved mutations and reports dropped on /metrics", async () => {
    const bundleDir = await buildBundle(MUTATION_MANIFEST);
    const { base } = await startServer(bundleDir, { ANVIL_ENV: "dev" });

    const jsonMetrics = (await (await fetch(`${base}/metrics`)).json()) as Record<string, unknown>;
    expect(jsonMetrics).toEqual({ records: 0, dropped: 0 });

    const openMetrics = await (await fetch(`${base}/metrics?format=openmetrics`)).text();
    expect(openMetrics).toContain("anvil_execution_records_dropped_total 0");
  }, 30_000);

  it("starts with unset ANVIL_ENV (prod) when the bundle has no approved mutating operation", async () => {
    const bundleDir = await buildBundle(READONLY_MANIFEST);
    const { base } = await startServer(bundleDir, {});

    const health = (await (await fetch(`${base}/healthz`)).json()) as Record<string, unknown>;
    expect(health.status).toBe("ok");
    expect(health.exporter).toBe("memory");
  }, 30_000);
});
