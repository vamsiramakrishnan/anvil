import { resolve } from "node:path";
import { type AirDocument, buildOperationApprovalBinding, operationDigest } from "@anvil/air";
import { loadAir, resolveAirPath } from "@anvil/refinement";
import { type ApprovalRecordSubject, normalizeReviewer } from "./approval-record.js";
import { resolveBundleDir } from "./bundle-io.js";
import {
  assertCompleteBundle,
  assertImmutableGatewayLineage,
  assertInsideExposureProfile,
  assertSafeBundleRoot,
  type BundleReprojectionResult,
  type ReprojectionDeps,
  type ReviewIdentity,
  reprojectBundleAtomically,
  validateApprovals,
} from "./bundle-reproject.js";
import { readBundleDir } from "./certify.js";

export type AdoptionErrorCode =
  | "approval/adopt_requires_approved"
  | "approval/adopt_digest_drifted";

/** Typed refusal raised when `anvil approve --adopt` cannot stamp a legacy digest. */
export class AdoptionError extends Error {
  readonly code: AdoptionErrorCode;

  constructor(code: AdoptionErrorCode, message: string) {
    super(message);
    this.name = "AdoptionError";
    this.code = code;
  }
}

export interface PreparedOperationAdoption {
  bundleDir: string;
  existingFiles: Record<string, string>;
  air: AirDocument;
  requested: string[];
  adopted: string[];
  alreadyStamped: string[];
  subjects: ApprovalRecordSubject[];
}

export interface OperationAdoptionResult {
  requested: string[];
  adopted: string[];
  alreadyStamped: string[];
  reprojection: BundleReprojectionResult;
}

/**
 * Prepare `anvil approve --adopt <path> <ids...>`: validate every gate without
 * writing, refuse unapproved or drifted operations, and stamp `Operation.approval`
 * (`operation_digest` v1) onto reviewed legacy-approved operations (ADR-0032).
 */
export function prepareOperationAdoption(
  path: string,
  ids: readonly string[],
): PreparedOperationAdoption {
  const bundleDir = resolve(resolveBundleDir(path));
  const airPath = resolve(resolveAirPath(path));
  assertSafeBundleRoot(bundleDir, airPath);

  const existingFiles = readBundleDir(bundleDir);
  assertCompleteBundle(existingFiles, bundleDir);
  const air = loadAir(path);
  const requested = [...new Set(ids)];
  validateApprovals(air.operations, requested);
  assertInsideExposureProfile(air, requested);

  const byId = new Map(air.operations.map((op) => [op.id, op]));
  const notApproved = requested.filter((id) => byId.get(id)?.state !== "approved");
  if (notApproved.length > 0) {
    throw new AdoptionError(
      "approval/adopt_requires_approved",
      `Adoption refused: --adopt only stamps digests onto already-approved legacy operations; not currently approved: ${notApproved.join(", ")}. Review and run \`anvil approve\` without --adopt.`,
    );
  }

  const drifted = requested.filter((id) => {
    const op = byId.get(id);
    return op?.approval?.digest !== undefined && op.approval.digest !== operationDigest(op);
  });
  if (drifted.length > 0) {
    throw new AdoptionError(
      "approval/adopt_digest_drifted",
      `Adoption refused: ${drifted.join(", ")} already carry a recorded operation_digest that no longer matches the current operation. Re-inspect and re-approve with \`anvil approve\` (without --adopt).`,
    );
  }

  const adopted: string[] = [];
  const alreadyStamped: string[] = [];
  for (const id of requested) {
    const op = byId.get(id);
    if (!op) continue;
    if (op.approval?.digest !== undefined) {
      alreadyStamped.push(id);
      continue;
    }
    adopted.push(id);
  }

  if (adopted.length > 0) {
    assertImmutableGatewayLineage(existingFiles, bundleDir, "Operation approval adoption", adopted);
  }

  const subjects: ApprovalRecordSubject[] = [];
  for (const id of adopted) {
    const op = byId.get(id);
    if (!op) continue;
    op.approval = buildOperationApprovalBinding(op);
    air.diagnostics = air.diagnostics.filter(
      (diag) => !(diag.operationId === op.id && diag.code === "approval/legacy_missing_digest"),
    );
    subjects.push({
      kind: "operation",
      id,
      from: "approved",
      to: "approved",
      operationDigest: op.approval.digest,
    });
  }

  return { bundleDir, existingFiles, air, requested, adopted, alreadyStamped, subjects };
}

/**
 * Stamp `operation_digest` v1 onto reviewed legacy approvals and reproject the
 * bundle atomically, recording one `approve_operations` entry in
 * `.anvil/approvals.jsonl` (`schemaVersion: 1`).
 */
export function adoptApprovalsInBundle(
  path: string,
  ids: readonly string[],
  deps: ReprojectionDeps = {},
  review: ReviewIdentity = {},
): OperationAdoptionResult {
  normalizeReviewer(review.reviewer);
  const prepared = prepareOperationAdoption(path, ids);
  const reprojection = reprojectBundleAtomically(path, prepared.air, deps, {
    action: "approve_operations",
    subjects: prepared.subjects,
    reviewer: review.reviewer,
    note: review.note ?? "Adopted legacy operation approval digest(s).",
  });
  return {
    requested: prepared.requested,
    adopted: prepared.adopted,
    alreadyStamped: prepared.alreadyStamped,
    reprojection,
  };
}
