# ADR-0033: Cross-language MCP tool descriptor digest (`descriptor_digest` v1)

**Status:** Accepted

## Context

Anvil, AIPlex (Go), and Straitjacket (Python) will pin upstream MCP tool descriptors returned by `tools/list` so that silent tool-definition drift (rug pulls, schema widening, or prompt-injection edits in descriptions) can be detected independently by any component in the stack.

Anvil already defines `hashCanonical` in `packages/air/src/hash.ts` for AIR `contractHash`, bundle hashing, and `operation_digest` v1 (ADR-0032). However, `hashCanonical` intentionally preserves JavaScript's `JSON.stringify` behavior:

- Object keys that look like canonical array indices (`0` through `2^32 - 2`) sort numerically before non-index keys (`"2"` before `"10"` before `"a"`), whereas Python's `json.dumps(sort_keys=True)` and Go's standard string sorting order keys lexicographically (`"10"` before `"2"` before `"a"`).
- Floating-point numbers such as `1.0` serialize as `1` in JavaScript and `1.0` in Python `json.dumps`.

Changing `hashCanonical` would invalidate stored AIR contract hashes, bundle hashes, and approval digests. Defining a separate cross-language digest over RFC 8785 (JSON Canonicalization Scheme, JCS) keeps all stored AIR hashes untouched while guaranteeing byte-identical digests across TypeScript, Go, and Python.

## Decision

### 1. RFC 8785 (JCS) canonicalization module

`@anvil/air` provides a small, self-contained RFC 8785 (JCS) canonicalizer in `packages/air/src/jcs.ts` (`canonicalizeJcs`, `compareJcsKeys`), exported through `packages/air/src/index.ts`.

- **Key ordering:** Object property names sort strictly by UTF-16 code unit order (RFC 8785 Section 3.2.3), never by JavaScript array-index order and never by UTF-8 byte order.
- **Number serialization:** Finite IEEE 754 binary64 numbers serialize using ECMAScript `Number::toString(x, 10)` (RFC 8785 Section 3.2.2.3), mapping `-0` and `0.0` to `0` and `1.0` to `1`. Non-finite numbers (`NaN`, `Infinity`, `-Infinity`) throw `TypeError`.
- **String serialization:** Control characters `0x00` through `0x1F`, `"`, and `\` escape per RFC 8785 Section 3.2.2.2 (lowercase `\u00xx`); `/` is not escaped; strings are never Unicode-normalized (NFC and NFD remain distinct); unpaired UTF-16 surrogates throw `TypeError`.
- **Scope boundary:** `canonicalizeJcs` is used only by `descriptor_digest` v1. `hashCanonical`, `contractHash`, `bundleHash`, and `operation_digest` v1 remain unchanged.

### 2. Definition of `descriptor_digest` v1

Given an MCP `tools/list` entry, `descriptor_digest` v1 (`descriptorDigest` in `packages/air/src/descriptor-digest.ts`) projects exactly six fields:

| Field | Required | Rules |
| --- | --- | --- |
| `name` | Yes | String tool identifier. |
| `title` | No | Omitted when absent (`undefined`); preserved when present, including `""`. |
| `description` | No | Omitted when absent (`undefined`); used in full with no prefix or truncation. |
| `inputSchema` | No | Omitted when absent (`undefined`); canonicalized recursively with JCS. |
| `outputSchema` | No | Omitted when absent (`undefined`); canonicalized recursively with JCS. |
| `annotations` | No | Omitted when absent (`undefined`); canonicalized recursively with JCS. |

Any field outside these six (for example `_meta` or vendor extensions) is excluded from the projection. Absent fields are omitted, never emitted as `null`. `descriptor_digest` v1 is the lowercase 64-character hexadecimal SHA-256 hash of the UTF-8 bytes of `canonicalizeJcs(projected)`.

### 3. Shared vector contract in `contracts/descriptor-digest/v1/`

The top-level directory `contracts/descriptor-digest/v1/` is the language-neutral source of truth for `descriptor_digest` v1:

- `vectors.json`: seeded with hand-written cases directly from RFC 8785 (including Section 3.2.2 string escaping, Section 3.2.3 UTF-16 sorting, and Appendix B IEEE 754 number serialization) to prove specification conformance, followed by generated edge-case vectors (integer-like keys, `1.0` vs `1`, astral and combining characters, NFC vs NFD, nested arrays, absent vs empty fields, extra ignored fields) to prove cross-language self-consistency.
- `known-deviations.json`: lists known non-matching implementations and permanent different-purpose hashes, starting with Anvil's own `hashCanonical` (`packages/air/src/hash.ts`). Consumers assert known deviations in both directions (failing if an unlisted deviation occurs and failing if a listed deviation stops deviating without updating the record).
- `MANIFEST.sha256`: `sha256sum`-formatted SHA-256 lines covering every file in `contracts/descriptor-digest/v1/` except `MANIFEST.sha256` itself, sorted by relative path.
- `README.md`: defines the file schemas and the vendoring convention. Downstream repositories (`aiplex`, `straitjacket`) vendor `contracts/descriptor-digest/v1/` alongside a `PIN` naming the Anvil commit SHA and the SHA-256 of `MANIFEST.sha256`, verify the manifest, and replay all vectors offline in CI.

### 4. Explicitly deferred

Wiring upstream MCP descriptor pinning into `mcp-upstream.ts` is deferred to the next round so the canonicalizer, digest contract, and cross-language test vectors land first without runtime churn.

## Consequences

- TypeScript (`anvil`), Go (`aiplex`), and Python (`straitjacket`) share one deterministic, RFC 8785-backed digest specification and one vendored vector pack verified by `MANIFEST.sha256`.
- Existing AIR `contractHash`, `bundleHash`, and `operation_digest` v1 values do not move.
- Any accidental drift in `canonicalizeJcs`, `descriptorDigest`, `hashCanonical`, or any file under `contracts/descriptor-digest/v1/` fails the replay and manifest test suite in CI.
