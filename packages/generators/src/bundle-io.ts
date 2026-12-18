import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { type AirDocument, type AirLoadOptions, airFromJson, airFromYaml } from "@anvil/air";

/**
 * Locating a bundle and its canonical AIR from the files already read. These
 * sit beside `readBundleDir`/`bundleHash` because the bundle layout — air.yaml
 * first, air.json as the projection — is this package's to know; every bundle
 * command in the CLI and every other reader of a generated directory resolves
 * a bundle through here so "which AIR is canonical" is answered exactly once.
 */

/** Accept a bundle directory or a path to its air.yaml/air.json. */
export function resolveBundleDir(path: string): string {
  if (!existsSync(path)) throw new Error(`No such bundle: ${path}`);
  return statSync(path).isDirectory() ? path : dirname(path);
}

/**
 * Load the canonical AIR from the already-read bundle files. The format
 * version gate runs inside the parse: a newer-major document is refused
 * (`air/incompatible_version`), an older one is read and reported through
 * `options.onWarning`.
 */
export function loadBundleAir(
  dir: string,
  files: Record<string, string>,
  options: AirLoadOptions = {},
): AirDocument {
  const yaml = files["air.yaml"];
  if (yaml !== undefined) return airFromYaml(yaml, options);
  const json = files["air.json"];
  if (json !== undefined) return airFromJson(json, options);
  throw new Error(`No air.yaml or air.json in ${dir}. Run \`anvil compile\` first.`);
}

/** Read the source tree for certification or harness packaging. */
export function readBundleFiles(
  dir: string,
  purpose: "certification" | "harness",
): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (rel: string): void => {
    for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.name === "node_modules" || (rel === "" && entry.name === ".anvil")) continue;
      if (entry.isSymbolicLink()) {
        throw new Error(
          `Unexpected symlink in bundle at ${childRel}; certification cannot bind external or mutable link targets.`,
        );
      }
      // Skip the live database, generated packages and Git metadata before reading
      // them. Worktrees can have a .git file. Nested names remain bundle content.
      if (purpose === "harness" && rel === "") {
        if (entry.name === ".git" || (entry.name === ".branchyard" && entry.isDirectory()))
          continue;
      }
      if (entry.isDirectory()) walk(childRel);
      else files[childRel] = readFileSync(join(dir, childRel), "utf8");
    }
  };
  walk("");
  return files;
}
