import {
  type AirDocument,
  buildOperationApprovalBinding,
  diffOperationDigestFields,
  type Operation,
  type OperationDigestField,
  operationDigest,
} from "@anvil/air";

export interface DemotedOperationApproval {
  operationId: string;
  expectedDigest: string;
  currentDigest: string;
  changedFields: OperationDigestField[];
}

export interface ApprovalDigestReconciliation {
  demoted: DemotedOperationApproval[];
  legacy: string[];
  preserved: string[];
}

const APPROVAL_DIGEST_CODES = new Set([
  "approval/digest_mismatch",
  "approval/legacy_missing_digest",
]);

function manifestExplicitlyNonApproved(op: Operation): boolean {
  return op.evidence.claims.some(
    (claim) =>
      claim.method === "manifest" && claim.predicate === "state" && claim.value !== "approved",
  );
}

/**
 * Reconcile every approved operation in `air` against its `operation_digest` v1
 * binding (ADR-0032), optionally carrying forward bindings from `previousAir`
 * during a recompile or reprojection:
 *
 *  - Matching digest: keeps `state: "approved"` and refreshes `op.approval`.
 *  - Mismatched digest: demotes to `state: "review_required"`, clears
 *    `op.approval`, records a reviewNote, and emits `approval/digest_mismatch`
 *    naming every changed field. No tightening exception exists in v1.
 *  - Legacy approval without a digest: NEVER silently demotes; emits warning
 *    `approval/legacy_missing_digest` guiding the operator to
 *    `anvil approve --adopt`.
 */
export function reconcileApprovalDigests(
  air: AirDocument,
  previousAir?: AirDocument,
): ApprovalDigestReconciliation {
  const previousById = new Map((previousAir?.operations ?? []).map((op) => [op.id, op]));
  air.diagnostics = air.diagnostics.filter((diag) => !APPROVAL_DIGEST_CODES.has(diag.code));

  const demoted: DemotedOperationApproval[] = [];
  const legacy: string[] = [];
  const preserved: string[] = [];

  for (const op of air.operations) {
    const prevOp = previousById.get(op.id);
    const prevBinding = prevOp?.state === "approved" ? prevOp.approval : undefined;

    if (op.state === "approved") {
      const binding = op.approval ?? prevBinding;
      if (!binding) {
        legacy.push(op.id);
        air.diagnostics.push({
          level: "warning",
          code: "approval/legacy_missing_digest",
          message: `Operation '${op.id}' is approved without an operation_digest (legacy approval); kept approved. Review it and run \`anvil approve --adopt <bundle> ${op.id}\` to bind its digest.`,
          operationId: op.id,
        });
        continue;
      }

      const currentDigest = operationDigest(op);
      if (binding.digest === currentDigest) {
        op.approval = buildOperationApprovalBinding(op);
        preserved.push(op.id);
        continue;
      }

      const changedFields = diffOperationDigestFields(op, {
        previousOperation: prevOp,
        fieldDigests: binding.fields,
      });
      op.state = "review_required";
      delete op.approval;
      const fieldSummary = changedFields.length > 0 ? changedFields.join(", ") : "operation_digest";
      const note = `Operation '${op.id}' changed after approval (changed fields: ${fieldSummary}); demoted to review_required. Inspect and re-approve with \`anvil approve\`.`;
      if (!op.reviewNotes.includes(note)) op.reviewNotes.push(note);
      air.diagnostics.push({
        level: "warning",
        code: "approval/digest_mismatch",
        message: note,
        operationId: op.id,
      });
      demoted.push({
        operationId: op.id,
        expectedDigest: binding.digest,
        currentDigest,
        changedFields,
      });
      continue;
    }

    // Recompile carry-forward for operations previously approved via `anvil approve`
    // (stamped in `previousAir` rather than declared `state: approved` in manifest).
    if (op.state !== "blocked" && prevBinding && !manifestExplicitlyNonApproved(op)) {
      const currentDigest = operationDigest(op);
      if (prevBinding.digest === currentDigest) {
        op.state = "approved";
        op.approval = buildOperationApprovalBinding(op);
        preserved.push(op.id);
      } else {
        const changedFields = diffOperationDigestFields(op, {
          previousOperation: prevOp,
          fieldDigests: prevBinding.fields,
        });
        op.state = "review_required";
        delete op.approval;
        const fieldSummary =
          changedFields.length > 0 ? changedFields.join(", ") : "operation_digest";
        const note = `Operation '${op.id}' changed after approval (changed fields: ${fieldSummary}); demoted to review_required. Inspect and re-approve with \`anvil approve\`.`;
        if (!op.reviewNotes.includes(note)) op.reviewNotes.push(note);
        air.diagnostics.push({
          level: "warning",
          code: "approval/digest_mismatch",
          message: note,
          operationId: op.id,
        });
        demoted.push({
          operationId: op.id,
          expectedDigest: prevBinding.digest,
          currentDigest,
          changedFields,
        });
      }
    }
  }

  return { demoted, legacy, preserved };
}
