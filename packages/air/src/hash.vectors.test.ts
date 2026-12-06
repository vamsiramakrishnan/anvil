import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { contractHash, hashCanonical, loadAirDocument } from "./index.js";

interface CanonicalHashVectors {
  hashCanonical: Array<{ name: string; value: unknown; sha256: string }>;
  frozenAir: {
    document: Record<string, unknown>;
    contractHash: string;
  };
}

const VECTORS: CanonicalHashVectors = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./__vectors__/canonical-hashes.json", import.meta.url)),
    "utf8",
  ),
);

describe("canonical hash golden vectors", () => {
  it("pins hashCanonical outputs byte for byte across frozen edge-case values", () => {
    expect(VECTORS.hashCanonical.length).toBeGreaterThanOrEqual(3);
    for (const entry of VECTORS.hashCanonical) {
      expect(hashCanonical(entry.value), `vector "${entry.name}" drifted`).toBe(entry.sha256);
    }
  });

  it("pins contractHash for a frozen AIR fixture while ignoring diagnostics", () => {
    const air = loadAirDocument(VECTORS.frozenAir.document);
    expect(contractHash(air)).toBe(VECTORS.frozenAir.contractHash);

    const withoutDiagnostics = { ...air, diagnostics: [] };
    expect(contractHash(withoutDiagnostics)).toBe(VECTORS.frozenAir.contractHash);

    const mutatedOp = {
      ...air,
      operations: air.operations.map((op) => ({
        ...op,
        description: `${op.description} Modified.`,
      })),
    };
    expect(contractHash(mutatedOp)).not.toBe(VECTORS.frozenAir.contractHash);
  });
});
