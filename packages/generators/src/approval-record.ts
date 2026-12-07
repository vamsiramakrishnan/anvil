import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  APPROVAL_RECORD_FILE,
  ApprovalRecord,
  type ApprovalRecordAction,
  type ApprovalRecordSubject,
  UNRECORDED_REVIEWER,
} from "@anvil/air";
import {
  appendDurable,
  type JsonlReadResult,
  readJsonlDurable,
  writeFileAtomic,
} from "@anvil/air/fs";

/**
 * The approval record: an append-only log of every decision that changed a
 * bundle's approval state, kept at `<bundle>/.anvil/approvals.jsonl`. One JSON
 * object per line, never rewritten — a line is added by the same atomic
 * reprojection that installs the decision, so a record without a matching
 * generation and a generation without a record cannot both exist.
 *
 * The log lives under `.anvil/`, which `readBundleDir` excludes from the
 * bundle's bytes: the record describes the bundle's history and must not
 * join the hash it records (`bundleHash.after` would otherwise be the hash
 * of a bundle that did not yet contain the line naming it).
 *
 * `reviewer` is never invented. A surface that has an identity passes it; one
 * that has none records `"unrecorded"` explicitly, so a reader cannot mistake
 * an absent field for an anonymous-by-design decision. An empty or whitespace
 * reviewer is refused rather than coerced to either.
 */

// The record's shape lives in AIR so a browser bundle (the review console)
// can validate one without importing this module's `node:fs`; the reading and
// writing stay here, beside the reprojection that appends a line.
export {
  APPROVAL_RECORD_FILE,
  ApprovalRecord,
  type ApprovalRecordAction,
  type ApprovalRecordSubject,
  UNRECORDED_REVIEWER,
} from "@anvil/air";

/** What a caller knows about the decision; the reprojection fills in time and hashes. */
export interface ApprovalRecordInput {
  action: ApprovalRecordAction;
  subjects: ApprovalRecordSubject[];
  reviewer?: string;
  note?: string;
}

/**
 * Normalize a reviewer identity: absent means `"unrecorded"`, present must be
 * non-empty. A blank identity is a request nobody made, so it is refused.
 */
export function normalizeReviewer(reviewer: string | undefined): string {
  if (reviewer === undefined) return UNRECORDED_REVIEWER;
  const trimmed = reviewer.trim();
  if (trimmed.length === 0) {
    throw new Error("A reviewer identity, when given, must not be empty.");
  }
  return trimmed;
}

export interface ApprovalRecordContext {
  bundleHash: { before: string; after: string };
  now?: () => Date;
}

export function buildApprovalRecord(
  input: ApprovalRecordInput,
  context: ApprovalRecordContext,
): ApprovalRecord {
  const note = input.note?.trim();
  return ApprovalRecord.parse({
    schemaVersion: 1,
    recordedAt: (context.now ?? (() => new Date()))().toISOString(),
    reviewer: normalizeReviewer(input.reviewer),
    action: input.action,
    subjects: input.subjects,
    bundleHash: context.bundleHash,
    ...(note ? { note } : {}),
  });
}

/** Append one record; returns the log's path. Creates `.anvil/` on first use. */
/**
 * Carry the log across an atomic swap by writing it into the STAGE, so the
 * rename that installs the new bytes installs the decision that produced them
 * in the same instant. Two failures this avoids: a record appended after the
 * swap can fail with the new surface already live, leaving a generation no
 * line accounts for; and the swap moves the old directory aside, so a log
 * written only to the old one is buried with it — which silently reduced an
 * append-only log to whichever decision came last.
 */
export function stageApprovalRecord(
  bundleDir: string,
  stageDir: string,
  record: ApprovalRecord,
): void {
  const priorPath = join(bundleDir, APPROVAL_RECORD_FILE);
  const priorState = readApprovalLog(bundleDir);
  if (priorState.status === "torn_final_line") {
    throw new Error(
      `${APPROVAL_RECORD_FILE}:${priorState.tornFinalLine.lineNumber} has a torn final line; recover via readApprovalLog before staging another decision`,
    );
  }
  const prior = existsSync(priorPath) ? readFileSync(priorPath, "utf8") : "";
  const path = join(stageDir, APPROVAL_RECORD_FILE);
  const head = prior.length === 0 || prior.endsWith("\n") ? prior : `${prior}\n`;
  writeFileAtomic(path, `${head}${JSON.stringify(ApprovalRecord.parse(record))}\n`);
}

/** Append one record durably with fsync; returns the log's path. Creates `.anvil/` on first use. */
export function appendApprovalRecord(bundleDir: string, record: ApprovalRecord): string {
  const path = join(bundleDir, APPROVAL_RECORD_FILE);
  appendDurable(path, `${JSON.stringify(ApprovalRecord.parse(record))}\n`);
  return path;
}

export type ApprovalLogReadResult = JsonlReadResult<ApprovalRecord>;

function parseApprovalRecordLine(raw: unknown, lineNumber: number): ApprovalRecord {
  const parsed = ApprovalRecord.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `${APPROVAL_RECORD_FILE}:${lineNumber} is not an approval record: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  return parsed.data;
}

/**
 * Read the approval log and surface a torn final line (unterminated last line
 * left by a mid-append crash) as `{ status: "torn_final_line", records, tornFinalLine }`
 * instead of silently dropping it. Any malformed interior or newline-terminated
 * line throws immediately.
 */
export function readApprovalLog(bundleDir: string): ApprovalLogReadResult {
  return readJsonlDurable(
    join(bundleDir, APPROVAL_RECORD_FILE),
    parseApprovalRecordLine,
    APPROVAL_RECORD_FILE,
  );
}

/** Every record in the log, oldest first. Malformed or torn lines are errors, not skipped entries. */
export function readApprovalRecords(bundleDir: string): ApprovalRecord[] {
  const result = readApprovalLog(bundleDir);
  if (result.status === "torn_final_line") {
    throw new Error(
      `${APPROVAL_RECORD_FILE}:${result.tornFinalLine.lineNumber} has a torn final line (recoverable via readApprovalLog): ${result.tornFinalLine.error}`,
    );
  }
  return result.records;
}

/** One line for `anvil inspect`: how many decisions the log holds and who made the last. */
export function summarizeApprovalRecords(records: readonly ApprovalRecord[]): string {
  if (records.length === 0) return "approval record: none (no decision has been recorded)";
  const last = records[records.length - 1] as ApprovalRecord;
  const decided = last.subjects.filter((subject) => subject.kind !== "generation");
  const what =
    decided.length > 0
      ? `${decided.length} ${decided[0]?.kind}(s)`
      : last.action === "rollback"
        ? "a prior generation"
        : "the projections";
  return `approval record: ${records.length} decision(s); last ${last.action} of ${what} by ${last.reviewer} at ${last.recordedAt}`;
}
