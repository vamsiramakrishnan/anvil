import { z } from "zod";

/**
 * The approval record's shape: an append-only log of every decision that
 * changed a bundle's approval state, one JSON object per line at
 * `<bundle>/.anvil/approvals.jsonl`.
 *
 * The SHAPE lives here, in AIR, and the reading and writing live in
 * `@anvil/generators` beside the reprojection that appends a line. The split
 * is what lets the review console — a browser bundle — validate a record it
 * displays without importing a package that reaches `node:fs` and
 * `node:async_hooks`, which do not exist in a browser.
 *
 * `reviewer` is never invented. A surface that has an identity passes it; one
 * that has none records `"unrecorded"` explicitly, so a reader cannot mistake
 * an absent field for an anonymous-by-design decision. An empty or whitespace
 * reviewer is refused rather than coerced to either.
 */

export const APPROVAL_RECORD_FILE = ".anvil/approvals.jsonl";
export const UNRECORDED_REVIEWER = "unrecorded";

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Approval digest binding stored optionally on an AIR Operation (ADR-0032).
 * Optional and never defaulted so existing AIR documents hash unchanged.
 */
export const OperationApprovalBinding = z.object({
  version: z.literal(1),
  /** Lowercase 64-hex SHA-256 `operation_digest` v1 computed via `hashCanonical`. */
  digest: z.string().regex(SHA256_HEX),
  /** Per-field SHA-256 digests over `OPERATION_DIGEST_FIELDS` for changed-field diagnostics. */
  fields: z.record(z.string(), z.string().regex(SHA256_HEX)).optional(),
});
export type OperationApprovalBinding = z.infer<typeof OperationApprovalBinding>;

export const ApprovalRecordSubject = z.object({
  kind: z.enum(["operation", "capability", "generation"]),
  id: z.string().min(1),
  /** Prior state (an operation state, a capability lifecycle, or a bundle hash). */
  from: z.string(),
  /** New state. */
  to: z.string(),
  /** Optional `operation_digest` v1 stamped when approving or adopting an operation (ADR-0032). */
  operationDigest: z.string().regex(SHA256_HEX).optional(),
});
export type ApprovalRecordSubject = z.infer<typeof ApprovalRecordSubject>;

export const ApprovalRecordAction = z.enum([
  "approve_operations",
  "approve_capability",
  "reject_capability",
  "reproject",
  "rollback",
]);
export type ApprovalRecordAction = z.infer<typeof ApprovalRecordAction>;

export const ApprovalRecord = z.object({
  schemaVersion: z.literal(1),
  recordedAt: z.string().refine((value) => !Number.isNaN(Date.parse(value)), "ISO timestamp"),
  reviewer: z.string().min(1),
  action: ApprovalRecordAction,
  subjects: z.array(ApprovalRecordSubject),
  bundleHash: z.object({
    before: z.string().regex(/^[0-9a-f]{64}$/),
    after: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  note: z.string().optional(),
});
export type ApprovalRecord = z.infer<typeof ApprovalRecord>;
