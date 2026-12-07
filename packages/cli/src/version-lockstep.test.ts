import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AIR_VERSION, AirDocument, loadAirDocument } from "@anvil/air";
import { generateBundle } from "@anvil/generators";
import { describe, expect, it } from "vitest";
import { VERSION } from "./program.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * Workspace packages intentionally not locked to the monorepo package release
 * version, each with an explicit reason so an unreviewed version drift fails.
 */
const INDEPENDENTLY_VERSIONED_PACKAGES: Readonly<Record<string, string>> = {
  "@anvil/docs":
    "Private Starlight documentation site (apps/docs); deployed as a static site rather than published as an npm package and intentionally unversioned.",
};

/**
 * Serialized format contracts versioned independently of the workspace npm
 * package release version (breaking package releases do not automatically bump
 * serialized format versions, and vice versa).
 */
const INDEPENDENTLY_VERSIONED_FORMATS = {
  "air-format": {
    version: AIR_VERSION,
    reason:
      "AIR_VERSION (packages/air/src/version.ts) and AirDocument.anvilVersion default version the serialized AIR schema independently of workspace package versions.",
  },
} as const;

interface WorkspacePackage {
  relPath: string;
  name: string;
  version: string | undefined;
}

function collectWorkspacePackages(): WorkspacePackage[] {
  const dirs: string[] = ["."];
  for (const group of ["packages", "apps"]) {
    const groupDir = join(root, group);
    if (!existsSync(groupDir)) continue;
    for (const entry of readdirSync(groupDir).sort()) {
      const full = join(groupDir, entry);
      if (statSync(full).isDirectory() && existsSync(join(full, "package.json"))) {
        dirs.push(join(group, entry));
      }
    }
  }
  return dirs.map((dir) => {
    const relPath = dir === "." ? "package.json" : join(dir, "package.json");
    const parsed = JSON.parse(readFileSync(join(root, relPath), "utf8")) as {
      name: string;
      version?: string;
    };
    return { relPath, name: parsed.name, version: parsed.version };
  });
}

describe("version lockstep", () => {
  it("keeps CLI VERSION, serve.ts fleet version, generated bundle pins, and every workspace package.json in lockstep", () => {
    const packages = collectWorkspacePackages();
    const rootPkg = packages.find((pkg) => pkg.relPath === "package.json");
    expect(rootPkg?.version).toBeDefined();
    const expected = rootPkg?.version as string;

    // Every workspace package.json (root included) must match unless listed with a reason.
    const drifted: string[] = [];
    for (const pkg of packages) {
      if (pkg.name in INDEPENDENTLY_VERSIONED_PACKAGES) {
        expect(INDEPENDENTLY_VERSIONED_PACKAGES[pkg.name]?.trim().length).toBeGreaterThan(0);
        continue;
      }
      if (pkg.version !== expected) {
        drifted.push(`${pkg.relPath} (${pkg.name}): expected ${expected}, found ${pkg.version}`);
      }
    }
    expect(drifted).toEqual([]);

    // No stale independent-package exemptions.
    const names = new Set(packages.map((pkg) => pkg.name));
    for (const exempt of Object.keys(INDEPENDENTLY_VERSIONED_PACKAGES)) {
      expect(names.has(exempt), `stale independent-version exemption for ${exempt}`).toBe(true);
    }

    // CLI VERSION constant matches workspace release version.
    expect(VERSION).toBe(expected);

    // serve.ts imports VERSION rather than hardcoding a version literal.
    const serveSrc = readFileSync(join(root, "packages/cli/src/commands/serve.ts"), "utf8");
    expect(serveSrc).toMatch(/import\s+\{[^}]*\bVERSION\b[^}]*\}\s+from\s+"\.\.\/program\.js"/);
    expect(serveSrc).toContain("version: VERSION,");
    expect(serveSrc).not.toMatch(/name:\s*"anvil-fleet"[\s\S]{0,80}version:\s*"\d+\.\d+\.\d+"/);

    // Generated bundle package.json @anvil/* dependency pins match ^<expected>.
    const air = loadAirDocument({
      service: { id: "lockstep", version: "1.0.0", source: { kind: "openapi" } },
      operations: [],
    });
    const bundle = generateBundle(air);
    const bundlePkg = JSON.parse(bundle.files["package.json"] ?? "{}") as {
      dependencies?: Record<string, string>;
    };
    const expectedPin = `^${expected}`;
    const anvilDeps = Object.entries(bundlePkg.dependencies ?? {}).filter(([dep]) =>
      dep.startsWith("@anvil/"),
    );
    expect(anvilDeps.length).toBeGreaterThanOrEqual(4);
    for (const [dep, range] of anvilDeps) {
      expect(range, `generated bundle pin for ${dep}`).toBe(expectedPin);
    }
  });

  it("keeps AirDocument anvilVersion default aligned with AIR_VERSION as an independently versioned format", () => {
    expect(INDEPENDENTLY_VERSIONED_FORMATS["air-format"].version).toBe(AIR_VERSION);
    expect(INDEPENDENTLY_VERSIONED_FORMATS["air-format"].reason.length).toBeGreaterThan(0);

    const parsed = AirDocument.parse({
      service: { id: "format-check", version: "1.0.0", source: { kind: "openapi" } },
    });
    expect(parsed.anvilVersion).toBe(AIR_VERSION);
  });
});
