/**
 * Build and validate an `McpSurfaceSnapshot` from a capture, and diff two
 * snapshots for server drift. Validation is a gate that returns findings as data:
 * a malformed tool schema, duplicate tool names, or a tool count over policy are
 * refusals, not silent acceptance.
 */
import { hashCanonical, snakeCase } from "@anvil/air";
import type { McpCapture, McpSurfaceSnapshot, McpTool } from "./model.js";

export interface SnapshotDiagnostic {
  level: "error" | "warning";
  code:
    | "mcp/malformed_tool_schema"
    | "mcp/duplicate_tool"
    | "mcp/tool_name_collision"
    | "mcp/tool_budget_exceeded"
    | "mcp/no_tools";
  message: string;
}

export interface BuildSnapshotOptions {
  /** Reject a surface advertising more than this many tools (agent selection budget). */
  maxTools?: number;
}

export type BuildSnapshotResult =
  | { ok: true; snapshot: McpSurfaceSnapshot }
  | { ok: false; diagnostics: SnapshotDiagnostic[] };

function isPlainObject(v: unknown): boolean {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Validate a capture and freeze it into a content-addressed snapshot. */
/**
 * The endpoint as it may be written down. An MCP endpoint routinely carries its
 * credential in the query string — Moodle's `?wstoken=` is the documented form —
 * and the snapshot is persisted to `mcp-surface.json`, copied into AIR's
 * `sourceRef.uri`, and echoed by `--json`. Every one of those is a place a
 * secret must not land, so the credential is stripped here, at the boundary
 * where the live URL stops being needed: the probe has already connected by the
 * time this runs, and nothing downstream reconnects from the snapshot.
 *
 * Fragments go too, and userinfo (`https://user:pass@host`) with them.
 */
export function credentialFreeEndpoint(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    // Not a URL — a stdio command line. Keep only the program, since arguments
    // are exactly where a token would be passed.
    return endpoint.split(/\s+/)[0] ?? "";
  }
}

export function buildMcpSurfaceSnapshot(
  capture: McpCapture,
  options: BuildSnapshotOptions = {},
): BuildSnapshotResult {
  const diagnostics: SnapshotDiagnostic[] = [];

  if (capture.tools.length === 0) {
    diagnostics.push({
      level: "error",
      code: "mcp/no_tools",
      message: "Server advertises no tools.",
    });
  }

  const seen = new Set<string>();
  // Distinct tool names that collapse to the same snake_case token would produce
  // colliding AIR operation ids and CLI commands downstream, silently dropping a
  // tool from the adopted surface. Group by canonical name to catch it here.
  const byCanonical = new Map<string, Set<string>>();
  for (const tool of capture.tools) {
    for (const field of ["inputSchema", "outputSchema"] as const) {
      if (field === "outputSchema" && tool[field] === undefined) continue;
      if (!isPlainObject(tool[field])) {
        diagnostics.push({
          level: "error",
          code: "mcp/malformed_tool_schema",
          message: `Tool '${tool.name}' has a non-object ${field}.`,
        });
      }
    }
    if (seen.has(tool.name)) {
      diagnostics.push({
        level: "error",
        code: "mcp/duplicate_tool",
        message: `Duplicate tool name '${tool.name}'.`,
      });
    }
    seen.add(tool.name);
    const canonical = snakeCase(tool.name);
    const group = byCanonical.get(canonical) ?? new Set<string>();
    group.add(tool.name);
    byCanonical.set(canonical, group);
  }
  for (const [canonical, names] of byCanonical) {
    if (names.size > 1) {
      diagnostics.push({
        level: "error",
        code: "mcp/tool_name_collision",
        message: `Tools ${[...names]
          .map((n) => `'${n}'`)
          .sort()
          .join(
            ", ",
          )} all map to the canonical name '${canonical}'; adopt them under distinct names.`,
      });
    }
  }

  if (options.maxTools !== undefined && capture.tools.length > options.maxTools) {
    diagnostics.push({
      level: "error",
      code: "mcp/tool_budget_exceeded",
      message: `Server advertises ${capture.tools.length} tools; policy allows ${options.maxTools}.`,
    });
  }

  if (diagnostics.some((d) => d.level === "error")) return { ok: false, diagnostics };

  const tools = [...capture.tools].sort((a, b) => a.name.localeCompare(b.name));
  const resources = [...(capture.resources ?? [])].sort((a, b) => a.uri.localeCompare(b.uri));
  const prompts = [...(capture.prompts ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  const digest = hashCanonical({
    protocolVersion: capture.protocolVersion,
    server: capture.server,
    transport: capture.transport,
    serverCapabilities: capture.serverCapabilities ?? {},
    tools,
    resources,
    prompts,
  });

  return {
    ok: true,
    snapshot: {
      schemaVersion: 1,
      endpoint: credentialFreeEndpoint(capture.endpoint),
      protocolVersion: capture.protocolVersion,
      server: capture.server,
      transport: capture.transport,
      serverCapabilities: capture.serverCapabilities ?? {},
      tools,
      resources,
      prompts,
      digest,
    },
  };
}

export interface McpDrift {
  addedTools: string[];
  removedTools: string[];
  changedTools: string[];
  protocolChanged: boolean;
}

/** Detect drift between a previously captured surface and a new one. */
export function diffMcpSurface(prev: McpSurfaceSnapshot, next: McpSurfaceSnapshot): McpDrift {
  const prevTools = new Map(prev.tools.map((t) => [t.name, t]));
  const nextTools = new Map(next.tools.map((t) => [t.name, t]));
  const digest = (t: McpTool | undefined) => (t ? hashCanonical(t) : "");
  return {
    addedTools: [...nextTools.keys()].filter((n) => !prevTools.has(n)).sort(),
    removedTools: [...prevTools.keys()].filter((n) => !nextTools.has(n)).sort(),
    changedTools: [...nextTools.keys()]
      .filter((n) => prevTools.has(n) && digest(prevTools.get(n)) !== digest(nextTools.get(n)))
      .sort(),
    protocolChanged: prev.protocolVersion !== next.protocolVersion,
  };
}
