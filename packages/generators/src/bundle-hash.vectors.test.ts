import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { contractHash, hashCanonical } from "@anvil/air";
import { CONTRACT_COMPILER_VERSION, compile, contractDigest } from "@anvil/compiler";
import { describe, expect, it } from "vitest";
import { bundleHash } from "./certify.js";
import { generateBundle } from "./index.js";

interface BundleHashVectors {
  frozenBundleFiles: {
    files: Record<string, string>;
    bundleHash: string;
  };
  paymentsExample: {
    contractCompilerVersion: string;
    airContractHash: string;
    compilerContractDigest: string;
    bundleHash: string;
  };
}

const VECTORS: BundleHashVectors = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../air/src/__vectors__/canonical-hashes.json", import.meta.url)),
    "utf8",
  ),
);
const PAYMENTS_DIR = fileURLToPath(new URL("../../../examples/payments/", import.meta.url));

describe("contract and bundle hash golden vectors", () => {
  it("pins bundleHash for a frozen file map while ignoring derived reports", () => {
    expect(bundleHash(VECTORS.frozenBundleFiles.files)).toBe(VECTORS.frozenBundleFiles.bundleHash);
    expect(
      bundleHash({
        ...VECTORS.frozenBundleFiles.files,
        "docs/README.md": "# Changed\n",
      }),
    ).not.toBe(VECTORS.frozenBundleFiles.bundleHash);
  });

  it("pins CONTRACT_COMPILER_VERSION and compiled examples/payments digests byte for byte", async () => {
    expect(CONTRACT_COMPILER_VERSION).toBe(VECTORS.paymentsExample.contractCompilerVersion);

    const spec = readFileSync(join(PAYMENTS_DIR, "openapi.yaml"), "utf8");
    const manifest = readFileSync(join(PAYMENTS_DIR, "anvil.yaml"), "utf8");
    const air = await compile({ spec, manifest, serviceId: "payments" });

    expect(contractHash(air)).toBe(VECTORS.paymentsExample.airContractHash);

    const digest = contractDigest({
      source: {
        snapshotId: "payments-example",
        sourceHash: hashCanonical({ spec, manifest }),
        entrypoints: [
          { path: "examples/payments/openapi.yaml", format: "openapi", version: "3.0.3" },
        ],
      },
      air,
      appliedOverlays: [],
    });
    expect(digest).toBe(VECTORS.paymentsExample.compilerContractDigest);

    const bundle = generateBundle(air);
    expect(bundleHash(bundle.files)).toBe(VECTORS.paymentsExample.bundleHash);
  });
});
