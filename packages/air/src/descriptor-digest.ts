import { createHash } from "node:crypto";
import { canonicalizeJcs } from "./jcs.js";

/** Contract identifier for cross-language MCP tool descriptor digests (ADR-0033). */
export const DESCRIPTOR_DIGEST_VERSION = "descriptor_digest/v1" as const;

/**
 * The six MCP `tools/list` fields hashed by `descriptor_digest` v1.
 * Absent fields are omitted (never serialized as `null`); `description` is
 * used in full with no prefix; any extra fields outside this list are ignored.
 */
export const DESCRIPTOR_DIGEST_FIELDS = [
  "name",
  "title",
  "description",
  "inputSchema",
  "outputSchema",
  "annotations",
] as const;

export type DescriptorDigestField = (typeof DESCRIPTOR_DIGEST_FIELDS)[number];

/** Subset of an MCP `tools/list` tool entry covered by `descriptor_digest` v1. */
export interface McpToolDescriptor {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: Record<string, unknown>;
}

/**
 * Project an MCP `tools/list` entry onto the six `descriptor_digest` v1 fields,
 * omitting absent (`undefined`) fields rather than emitting `null`, and keeping
 * `description` verbatim with no prefix.
 */
export function projectToolDescriptor(descriptor: McpToolDescriptor): Record<string, unknown> {
  if (typeof descriptor.name !== "string") {
    throw new TypeError("descriptorDigest: tool descriptor requires a string `name`");
  }
  const projected: Record<string, unknown> = { name: descriptor.name };
  if (descriptor.title !== undefined) projected.title = descriptor.title;
  if (descriptor.description !== undefined) projected.description = descriptor.description;
  if (descriptor.inputSchema !== undefined) projected.inputSchema = descriptor.inputSchema;
  if (descriptor.outputSchema !== undefined) projected.outputSchema = descriptor.outputSchema;
  if (descriptor.annotations !== undefined) projected.annotations = descriptor.annotations;
  return projected;
}

/** RFC 8785 (JCS) canonical JSON for the six `descriptor_digest` v1 fields. */
export function canonicalizeToolDescriptor(descriptor: McpToolDescriptor): string {
  return canonicalizeJcs(projectToolDescriptor(descriptor));
}

/**
 * Compute `descriptor_digest` v1: lowercase 64-character hex SHA-256 over the
 * UTF-8 bytes of the RFC 8785 (JCS) canonical JSON of
 * `{ name, title, description, inputSchema, outputSchema, annotations }`.
 */
export function descriptorDigest(descriptor: McpToolDescriptor): string {
  const canonical = canonicalizeToolDescriptor(descriptor);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}
