import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  canonicalizeToolDescriptor,
  DESCRIPTOR_DIGEST_FIELDS,
  DESCRIPTOR_DIGEST_VERSION,
  descriptorDigest,
  type McpToolDescriptor,
} from "./descriptor-digest.js";
import { hashCanonical } from "./hash.js";
import { canonicalizeJcs } from "./jcs.js";

const CONTRACT_DIR = fileURLToPath(
  new URL("../../../contracts/descriptor-digest/v1", import.meta.url),
);

interface JcsVector {
  id: string;
  origin: "rfc8785-handwritten" | "generated";
  reference?: string;
  description: string;
  inputJson: string;
  canonical: string;
  sha256: string;
}

interface DescriptorVector {
  id: string;
  origin: "generated";
  description: string;
  descriptorJson: string;
  canonical: string;
  sha256: string;
}

interface VectorsFile {
  schemaVersion: number;
  contract: string;
  jcsVectors: JcsVector[];
  descriptorVectors: DescriptorVector[];
}

interface KnownDeviation {
  id: string;
  implementation: string;
  source: string;
  status: string;
  summary: string;
  reason: string;
  witnessInputJson: string;
  jcsCanonical: string;
  jcsSha256: string;
  implementationSha256: string;
  assertBothDirections: boolean;
}

interface KnownDeviationsFile {
  schemaVersion: number;
  contract: string;
  deviations: KnownDeviation[];
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function sha256Bytes(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function walkRelativeFiles(root: string, dir: string = root): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      out.push(...walkRelativeFiles(root, full));
    } else {
      out.push(relative(root, full).replaceAll("\\", "/"));
    }
  }
  return out;
}

const VECTORS = JSON.parse(readFileSync(join(CONTRACT_DIR, "vectors.json"), "utf8")) as VectorsFile;

const KNOWN_DEVIATIONS = JSON.parse(
  readFileSync(join(CONTRACT_DIR, "known-deviations.json"), "utf8"),
) as KnownDeviationsFile;

describe("contracts/descriptor-digest/v1 manifest and RFC 8785 replay (ADR-0033)", () => {
  it("verifies MANIFEST.sha256 covers every file except itself in sorted path order", () => {
    const manifestText = readFileSync(join(CONTRACT_DIR, "MANIFEST.sha256"), "utf8");
    const lines = manifestText.split("\n").filter((line) => line.length > 0);
    expect(lines.length).toBeGreaterThan(0);

    const parsed = lines.map((line) => {
      const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
      expect(match, `malformed MANIFEST.sha256 line: ${line}`).not.toBeNull();
      return {
        hash: match?.[1] as string,
        path: match?.[2] as string,
      };
    });

    const manifestPaths = parsed.map((entry) => entry.path);
    const sortedManifestPaths = [...manifestPaths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(manifestPaths).toEqual(sortedManifestPaths);
    expect(manifestPaths).not.toContain("MANIFEST.sha256");

    const diskPaths = walkRelativeFiles(CONTRACT_DIR)
      .filter((rel) => rel !== "MANIFEST.sha256")
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(manifestPaths).toEqual(diskPaths);

    for (const entry of parsed) {
      const actual = sha256Bytes(readFileSync(join(CONTRACT_DIR, entry.path)));
      expect(actual, `manifest hash mismatch for ${entry.path}`).toBe(entry.hash);
    }
  });

  it("replays every hand-written RFC 8785 and generated JCS vector byte for byte", () => {
    expect(VECTORS.schemaVersion).toBe(1);
    expect(VECTORS.contract).toBe(DESCRIPTOR_DIGEST_VERSION);

    const handwritten = VECTORS.jcsVectors.filter((v) => v.origin === "rfc8785-handwritten");
    const generated = VECTORS.jcsVectors.filter((v) => v.origin === "generated");
    expect(handwritten.length).toBeGreaterThanOrEqual(15);
    expect(generated.length).toBeGreaterThanOrEqual(6);

    for (const vector of VECTORS.jcsVectors) {
      const parsed = JSON.parse(vector.inputJson) as unknown;
      const canonical = canonicalizeJcs(parsed);
      expect(canonical, `JCS canonical mismatch on ${vector.id}`).toBe(vector.canonical);
      expect(sha256Text(canonical), `JCS sha256 mismatch on ${vector.id}`).toBe(vector.sha256);
    }

    const byId = new Map(VECTORS.jcsVectors.map((v) => [v.id, v]));
    expect(byId.get("generated_nfc_string")?.sha256).not.toBe(
      byId.get("generated_nfd_string")?.sha256,
    );
  });

  it("replays every descriptor_digest v1 vector and enforces field projection invariants", () => {
    expect(DESCRIPTOR_DIGEST_FIELDS).toEqual([
      "name",
      "title",
      "description",
      "inputSchema",
      "outputSchema",
      "annotations",
    ]);

    for (const vector of VECTORS.descriptorVectors) {
      const descriptor = JSON.parse(vector.descriptorJson) as McpToolDescriptor;
      const canonical = canonicalizeToolDescriptor(descriptor);
      const digest = descriptorDigest(descriptor);
      expect(canonical, `descriptor canonical mismatch on ${vector.id}`).toBe(vector.canonical);
      expect(digest, `descriptor digest mismatch on ${vector.id}`).toBe(vector.sha256);
    }

    const byId = new Map(VECTORS.descriptorVectors.map((v) => [v.id, v]));
    // Absent fields omitted vs explicit empty fields.
    expect(byId.get("minimal_name_only")?.sha256).not.toBe(
      byId.get("explicit_empty_fields")?.sha256,
    );
    // Extra fields outside the 6-field contract are ignored.
    expect(byId.get("minimal_name_only")?.sha256).toBe(
      byId.get("extra_non_contract_fields_ignored")?.sha256,
    );
    // Explicit undefined properties match absent properties.
    expect(
      descriptorDigest({
        name: "ping",
        title: undefined,
        description: undefined,
        inputSchema: undefined,
        outputSchema: undefined,
        annotations: undefined,
      }),
    ).toBe(byId.get("minimal_name_only")?.sha256);
    // 1.0 vs 1 and -0.0 vs 0 canonicalize identically.
    expect(byId.get("float_one_point_zero")?.sha256).toBe(
      byId.get("integer_one_equivalent")?.sha256,
    );
    // NFC and NFD descriptions remain distinct (no Unicode normalization).
    expect(byId.get("nfc_description")?.sha256).not.toBe(byId.get("nfd_description")?.sha256);
  });

  it("asserts known-deviations.json in both directions", () => {
    expect(KNOWN_DEVIATIONS.schemaVersion).toBe(1);
    expect(KNOWN_DEVIATIONS.contract).toBe(DESCRIPTOR_DIGEST_VERSION);
    expect(KNOWN_DEVIATIONS.deviations.length).toBeGreaterThanOrEqual(1);

    const hashCanonicalDeviation = KNOWN_DEVIATIONS.deviations.find(
      (d) => d.implementation === "anvil:@anvil/air:hashCanonical",
    );
    expect(hashCanonicalDeviation).toBeDefined();

    for (const deviation of KNOWN_DEVIATIONS.deviations) {
      expect(deviation.assertBothDirections).toBe(true);
      // No known deviation is allowed for the reference descriptor_digest implementation itself.
      expect(deviation.implementation).not.toContain("canonicalizeJcs");
      expect(deviation.implementation).not.toContain("descriptorDigest");

      const witness = JSON.parse(deviation.witnessInputJson) as unknown;
      const jcsCanonical = canonicalizeJcs(witness);
      const jcsHash = sha256Text(jcsCanonical);
      expect(jcsCanonical).toBe(deviation.jcsCanonical);
      expect(jcsHash).toBe(deviation.jcsSha256);

      if (deviation.implementation === "anvil:@anvil/air:hashCanonical") {
        const actualHashCanonical = hashCanonical(witness);
        // Direction 1: hashCanonical MUST still deviate as documented (protects stored AIR hashes).
        expect(actualHashCanonical).toBe(deviation.implementationSha256);
        expect(actualHashCanonical).not.toBe(deviation.jcsSha256);
      }
    }
  });

  it("rejects non-I-JSON inputs in canonicalizeJcs and invalid descriptors in descriptorDigest", () => {
    expect(() => canonicalizeJcs(Number.NaN)).toThrow(TypeError);
    expect(() => canonicalizeJcs(Number.POSITIVE_INFINITY)).toThrow(TypeError);
    expect(() => canonicalizeJcs(Number.NEGATIVE_INFINITY)).toThrow(TypeError);
    expect(() => canonicalizeJcs(1n)).toThrow(TypeError);
    expect(() => canonicalizeJcs(undefined)).toThrow(TypeError);
    expect(() => canonicalizeJcs([1, undefined])).toThrow(TypeError);
    expect(() => canonicalizeJcs("\ud800")).toThrow(TypeError);
    expect(() => canonicalizeJcs("\udc00")).toThrow(TypeError);
    expect(() => canonicalizeJcs({ "\ud800": "bad-key" })).toThrow(TypeError);

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => canonicalizeJcs(circular)).toThrow(TypeError);

    expect(() => descriptorDigest({ name: 123 as unknown as string })).toThrow(TypeError);
  });
});
