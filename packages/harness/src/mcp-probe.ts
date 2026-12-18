import { type McpCapture, type McpCaptureResult, type McpProbe, McpTool } from "@anvil/compiler";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

/**
 * The real MCP probe — the impure edge `adoptMcp` declares and nothing
 * implemented.
 *
 * `@anvil/compiler` owns adoption as a pure function of a captured surface and
 * deliberately cannot open a socket; the only probe that existed was the fake
 * one its tests use. So the whole adoption path — capture, AIR, capability
 * contracts, surface signature, plan — was reachable from a unit test and from
 * nowhere else. This is the socket.
 *
 * It lives in `@anvil/harness` because that is already where Anvil is an MCP
 * *client* (`mcp-source.ts` connects to the servers `anvil enrich` consults),
 * so the transport-selection rules have one home rather than two.
 */

/** How the endpoint string is interpreted. */
export interface ProbeOptions {
  /** Headers for an HTTP endpoint; `${VAR}` resolves from the environment. */
  headers?: Record<string, string>;
  /** Injectable transport, so adoption is testable without a live server. */
  transportFactory?: (endpoint: string) => Promise<Transport>;
  /** Milliseconds before a capture is abandoned. */
  timeoutMs?: number;
}

function resolveEnvRefs(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    out[name] = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, key: string) =>
      process.env[key] === undefined ? "" : String(process.env[key]),
    );
  }
  return out;
}

/**
 * An endpoint is a URL (remote, streamable HTTP) or a local command line
 * (stdio). A `stdio:` prefix forces the latter for a command that would
 * otherwise parse as a URL.
 */
export function transportKindFor(endpoint: string): "stdio" | "streamable-http" {
  if (endpoint.startsWith("stdio:")) return "stdio";
  return /^https?:\/\//i.test(endpoint) ? "streamable-http" : "stdio";
}

async function defaultTransport(endpoint: string, options: ProbeOptions): Promise<Transport> {
  if (transportKindFor(endpoint) === "streamable-http") {
    const { StreamableHTTPClientTransport } = await import(
      "@modelcontextprotocol/sdk/client/streamableHttp.js"
    );
    return new StreamableHTTPClientTransport(new URL(endpoint), {
      requestInit: { headers: resolveEnvRefs(options.headers ?? {}) },
    });
  }
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const line = endpoint.replace(/^stdio:/, "").trim();
  const [command, ...args] = line.split(/\s+/);
  if (command === undefined || command.length === 0) {
    throw new Error("a stdio endpoint must name a command to run");
  }
  return new StdioClientTransport({ command, args });
}

/**
 * The 3xx status of a redirect the HTTP transport did not follow. Since MCP SDK
 * 1.32 it follows a redirect only within the endpoint's origin, so `--header`
 * values never reach a host the operator did not name; that default is kept.
 */
async function redirectStatus(error: unknown): Promise<number | undefined> {
  const { StreamableHTTPError } = await import(
    "@modelcontextprotocol/sdk/client/streamableHttp.js"
  );
  return error instanceof StreamableHTTPError &&
    typeof error.code === "number" &&
    error.code >= 300 &&
    error.code < 400
    ? error.code
    : undefined;
}

/** Bound even servers that emit an endless series of distinct cursors. */
const MAX_TOOL_PAGES = 1024;

/** Capture one complete catalog or refuse it. */
async function listTools(client: Client): Promise<McpTool[]> {
  const tools: McpTool[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let n = 0; n < MAX_TOOL_PAGES; n++) {
    const page = await client.listTools(cursor === undefined ? undefined : { cursor });
    // AIPlex can return HTTP success with a partial aggregate and no cursor.
    if (page._meta?.["io.aiplex/truncated"] !== undefined) {
      throw new Error("AIPlex reported an incomplete tool catalog");
    }
    for (const tool of page.tools) tools.push(McpTool.parse(tool));
    cursor = page.nextCursor;
    if (cursor === undefined) return tools;
    if (seen.has(cursor)) throw new Error("the server repeated a tools/list cursor");
    seen.add(cursor);
  }
  throw new Error(`tools/list exceeded ${MAX_TOOL_PAGES} pages`);
}

/**
 * Connect to an MCP server and capture its advertised surface.
 *
 * Every failure is returned as data, never thrown: an unreachable endpoint is a
 * fact about the adoption, and `adoptMcp` already models it that way.
 */
export function mcpProbe(options: ProbeOptions = {}): McpProbe {
  return {
    async capture(endpoint: string): Promise<McpCaptureResult> {
      const client = new Client({ name: "anvil-adopt", version: "0.1.0" });
      const timeoutMs = options.timeoutMs ?? 30_000;
      // The timer is cleared when the race settles. Left running, a referenced
      // 30-second timeout keeps the event loop alive after a fast success, and
      // the CLI sets `process.exitCode` rather than calling `process.exit` — so
      // `anvil adopt` would appear to hang for the whole timeout after having
      // already done its work.
      const deadline = <T>(promise: Promise<T>, label: string): Promise<T> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const expiry = new Promise<T>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs);
        });
        return Promise.race([promise, expiry]).finally(() => {
          if (timer !== undefined) clearTimeout(timer);
        });
      };
      let transport: Transport;
      try {
        transport = options.transportFactory
          ? await options.transportFactory(endpoint)
          : await defaultTransport(endpoint, options);
      } catch (error) {
        return {
          ok: false,
          code: "unreachable",
          message: error instanceof Error ? error.message : "the endpoint could not be prepared",
        };
      }
      try {
        await deadline(client.connect(transport), "handshake");
      } catch (error) {
        if (transportKindFor(endpoint) !== "streamable-http") {
          return {
            ok: false,
            code: "unreachable",
            message: `the MCP server could not be started: ${error instanceof Error ? error.message : "unknown error"}`,
          };
        }
        // Never echo the transport's message verbatim for an HTTP endpoint: it
        // can carry the URL, and a Moodle MCP endpoint carries its token in the
        // query string.
        const redirect = await redirectStatus(error);
        return {
          ok: false,
          code: "unreachable",
          message:
            redirect === undefined
              ? "the MCP endpoint could not be reached or refused the handshake"
              : `the MCP endpoint answered HTTP ${redirect} with a redirect, which is not followed (only a 307 or 308 within the same origin is); pass the final (post-redirect) URL as the endpoint`,
        };
      }
      try {
        const tools = await deadline(listTools(client), "tools/list");
        const version = client.getServerVersion();
        const capture: McpCapture = {
          endpoint,
          protocolVersion: "unknown",
          server: {
            name: version?.name ?? "unknown",
            version: version?.version ?? "unknown",
          },
          transport: transportKindFor(endpoint),
          serverCapabilities: (client.getServerCapabilities() ?? {}) as Record<string, unknown>,
          tools,
        };
        return { ok: true, capture };
      } catch (error) {
        return {
          ok: false,
          code: "protocol_error",
          message: `the server did not answer tools/list: ${error instanceof Error ? error.message : "unknown error"}`,
        };
      } finally {
        await client.close().catch(() => undefined);
      }
    },
  };
}
