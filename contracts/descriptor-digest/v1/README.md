# `descriptor_digest` v1 Contract Vectors

This directory is the language-neutral specification and test-vector pack for `descriptor_digest` v1 (ADR-0033). Anvil (TypeScript), AIPlex (Go), and Straitjacket (Python) all consume this pack so every component computes identical SHA-256 digests for upstream MCP `tools/list` descriptors.

## Digest Definition

Given an MCP `tools/list` tool entry:

1. Project exactly six fields: `name`, `title`, `description`, `inputSchema`, `outputSchema`, and `annotations`.
   - `name` is required and must be a string.
   - Absent optional fields are omitted from the projected object (never emitted as `null`).
   - Explicit empty values (such as `""` or `{}`) are preserved and produce a different digest from omitted fields.
   - `description` is used in full, with no prefix, truncation, or Unicode normalization.
   - Any fields outside these six (such as `_meta`) are ignored.
2. Serialize the projected object using RFC 8785 (JSON Canonicalization Scheme, JCS):
   - No insignificant whitespace.
   - Object keys sorted strictly by UTF-16 code unit order (RFC 8785 Section 3.2.3), not JavaScript array-index order and not UTF-8 byte order.
   - Numbers formatted per ECMAScript `Number::toString(x, 10)` (RFC 8785 Section 3.2.2.3), mapping `-0` and `0.0` to `0` and `1.0` to `1`, and rejecting `NaN` and `Infinity`.
   - Strings escaped per RFC 8785 Section 3.2.2.2 (lowercase `\u00xx` for remaining `0x00..0x1F`, `/` unescaped, no NFC/NFD normalization, lone surrogates rejected).
3. Compute lowercase 64-character hexadecimal SHA-256 over the UTF-8 bytes of the canonical JCS string.

## File Schemas

### `vectors.json`

Top-level JSON object:

- `schemaVersion`: integer (`1`).
- `contract`: string (`"descriptor_digest/v1"`).
- `jcsVectors`: array of raw RFC 8785 canonicalization vectors:
  - `id`: unique string identifier.
  - `origin`: `"rfc8785-handwritten"` (authored directly from RFC 8785 to prove specification conformance) or `"generated"` (edge cases proving cross-language self-consistency).
  - `reference`: optional citation string (for hand-written RFC 8785 cases).
  - `description`: human-readable description of what the vector tests.
  - `inputJson`: raw JSON string preserving exact input lexical form (such as `1.0`, `1E30`, `-0.0`, or escape sequences). Consumers parse `inputJson` with their standard JSON parser before canonicalizing.
  - `canonical`: expected RFC 8785 canonical JSON string.
  - `sha256`: expected lowercase 64-hex SHA-256 of the UTF-8 bytes of `canonical`.
- `descriptorVectors`: array of MCP tool descriptor vectors:
  - `id`: unique string identifier.
  - `origin`: `"generated"`.
  - `description`: human-readable description.
  - `descriptorJson`: raw JSON string representing one MCP `tools/list` entry. Consumers parse `descriptorJson` before projecting and hashing.
  - `canonical`: expected RFC 8785 canonical JSON string of the 6-field projection.
  - `sha256`: expected lowercase 64-hex `descriptor_digest` v1.

### `known-deviations.json`

Top-level JSON object recording known non-matching implementations or permanent different-purpose hashes:

- `schemaVersion`: integer (`1`).
- `contract`: string (`"descriptor_digest/v1"`).
- `deviations`: array of deviation records:
  - `id`: unique string identifier.
  - `implementation`: component and symbol identifier (for example `"anvil:@anvil/air:hashCanonical"`).
  - `source`: repository-relative source path.
  - `status`: `"permanent-different-purpose"` or `"temporary-known-bug"`.
  - `summary`: concise summary of the difference.
  - `reason`: why the difference exists and whether it is permanent.
  - `witnessInputJson`: raw JSON string demonstrating the divergence.
  - `jcsCanonical`: expected RFC 8785 canonical JSON for `witnessInputJson`.
  - `jcsSha256`: expected SHA-256 of `jcsCanonical`.
  - `implementationSha256`: expected SHA-256 produced by the deviating implementation on `witnessInputJson`.
  - `assertBothDirections`: boolean (`true`).

### `MANIFEST.sha256`

Standard `sha256sum` format (`<64-lowercase-hex>  <relative-path>\n`) listing every file in `contracts/descriptor-digest/v1/` except `MANIFEST.sha256` itself, sorted lexicographically by relative path.

## Vendoring and CI Replay Convention

Downstream repositories (`aiplex`, `straitjacket`, and any other verifier) adopt this contract as follows:

1. Vendor the entire `contracts/descriptor-digest/v1/` directory verbatim into the downstream repository without modifying any file inside it.
2. Commit a `PIN` file beside the vendored directory recording:
   - the upstream `anvil` git commit SHA;
   - the SHA-256 hash of `MANIFEST.sha256` itself.
3. Run an offline CI test that:
   - verifies `MANIFEST.sha256` lists every file in the vendored directory except itself in sorted order and matches every file's actual SHA-256;
   - replays every entry in `jcsVectors` and `descriptorVectors` against the local implementation;
   - asserts `known-deviations.json` in **both directions**:
     1. no unlisted vector may deviate from `vectors.json`;
     2. every deviation record targeting the local codebase must actually produce its recorded `implementationSha256` (distinct from `jcsSha256`). If a deviation stops deviating, the test fails until the stale deviation record is updated or removed.
