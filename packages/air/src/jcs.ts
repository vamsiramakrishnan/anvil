/**
 * RFC 8785 (JSON Canonicalization Scheme, JCS) serializer.
 *
 * Used ONLY by `descriptor_digest` v1 (ADR-0033) so TypeScript (anvil), Go
 * (aiplex), and Python (straitjacket) compute byte-identical digests for
 * upstream MCP tool descriptors.
 *
 * Do NOT replace `hashCanonical` (`./hash.ts`), `contractHash`, `bundleHash`,
 * or `operation_digest` v1 with this module: stored AIR and bundle hashes
 * depend on `hashCanonical`'s historical key ordering.
 */

function assertWellFormedString(value: string): void {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
        continue;
      }
      throw new TypeError("canonicalizeJcs: unpaired high surrogate in string");
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      throw new TypeError("canonicalizeJcs: unpaired low surrogate in string");
    }
  }
}

/**
 * RFC 8785 Section 3.2.3 property-name comparator: sort strictly by UTF-16
 * code unit order, NOT JavaScript array-index order and NOT UTF-8 byte order.
 */
export function compareJcsKeys(a: string, b: string): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = a.charCodeAt(i) - b.charCodeAt(i);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

function serializeJcsString(value: string): string {
  assertWellFormedString(value);
  // Per ECMA-262 QuoteJSONString, JSON.stringify escapes 0x08/0x09/0x0a/0x0c/0x0d,
  // `"`, `\`, and remaining 0x00..0x1f as lowercase \u00xx, does not escape `/`,
  // and emits all other well-formed Unicode code points verbatim without
  // NFC/NFD normalization, matching RFC 8785 Section 3.2.2.2.
  return JSON.stringify(value);
}

function serializeJcsNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new TypeError(
      `canonicalizeJcs: non-finite number (${String(value)}) is not valid I-JSON`,
    );
  }
  if (Object.is(value, -0)) return "0";
  // RFC 8785 Section 3.2.2.3 mandates ECMAScript Number::toString(x, 10).
  return Number.prototype.toString.call(value);
}

function serializeJcsValue(value: unknown, seen: Set<object>): string {
  if (value === null) return "null";
  const kind = typeof value;
  if (kind === "boolean") return value ? "true" : "false";
  if (kind === "number") return serializeJcsNumber(value as number);
  if (kind === "string") return serializeJcsString(value as string);
  if (kind !== "object") {
    throw new TypeError(`canonicalizeJcs: unsupported value type '${kind}'`);
  }

  const obj = value as object;
  if (seen.has(obj)) {
    throw new TypeError("canonicalizeJcs: circular structure cannot be canonicalized");
  }
  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      const parts: string[] = [];
      for (let i = 0; i < obj.length; i++) {
        parts.push(serializeJcsValue(obj[i], seen));
      }
      return `[${parts.join(",")}]`;
    }

    const record = obj as Record<string, unknown>;
    const keys = Object.keys(record).sort(compareJcsKeys);
    const entries: string[] = [];
    for (const key of keys) {
      const prop = record[key];
      if (prop === undefined) continue;
      entries.push(`${serializeJcsString(key)}:${serializeJcsValue(prop, seen)}`);
    }
    return `{${entries.join(",")}}`;
  } finally {
    seen.delete(obj);
  }
}

/**
 * Serialize a JSON value to its RFC 8785 (JCS) canonical string representation.
 * Rejects non-finite numbers, lone UTF-16 surrogates, BigInt, functions,
 * symbols, cycles, and undefined values (except absent object properties).
 */
export function canonicalizeJcs(value: unknown): string {
  return serializeJcsValue(value, new Set<object>());
}
