import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname } from "node:path";

/** Injectible filesystem primitives for deterministic crash / fault-injection tests. */
export interface DurableFsOps {
  existsSync?: typeof existsSync;
  mkdirSync?: typeof mkdirSync;
  openSync?: typeof openSync;
  writeFileSync?: typeof writeFileSync;
  fsyncSync?: typeof fsyncSync;
  closeSync?: typeof closeSync;
  renameSync?: typeof renameSync;
  rmSync?: typeof rmSync;
}

const DEFAULT_FS_OPS: Required<DurableFsOps> = {
  existsSync,
  mkdirSync,
  openSync,
  writeFileSync,
  fsyncSync,
  closeSync,
  renameSync,
  rmSync,
};

function resolveOps(overrides?: DurableFsOps): Required<DurableFsOps> {
  return overrides ? { ...DEFAULT_FS_OPS, ...overrides } : DEFAULT_FS_OPS;
}

function fsyncDirectory(dir: string, ops: Required<DurableFsOps>): void {
  const directory = ops.openSync(dir, "r");
  try {
    ops.fsyncSync(directory);
  } finally {
    ops.closeSync(directory);
  }
}

export interface WriteFileAtomicOptions {
  /** File mode applied to the new temporary file (`0o644` by default). */
  mode?: number;
  /** Directory mode passed to `mkdirSync(..., { recursive: true })` when creating parents. */
  dirMode?: number;
  /** Fault-injection overrides for testing crash recovery. */
  fsOps?: DurableFsOps;
}

/**
 * Atomically replace `filePath` with `data`: write a uniquely suffixed sibling
 * temporary file (`wx`), flush its descriptor (`fsyncSync`), rename over the
 * target path, and fsync the parent directory. If any step before rename fails,
 * the previous `filePath` remains untouched and the temporary file is cleaned up.
 */
export function writeFileAtomic(
  filePath: string,
  data: string | Uint8Array,
  options: WriteFileAtomicOptions = {},
): void {
  const ops = resolveOps(options.fsOps);
  const mode = options.mode ?? 0o644;
  ops.mkdirSync(
    dirname(filePath),
    options.dirMode !== undefined
      ? { recursive: true, mode: options.dirMode }
      : { recursive: true },
  );
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  const fd = ops.openSync(temporary, "wx", mode);
  try {
    try {
      ops.writeFileSync(fd, data);
      ops.fsyncSync(fd); // sync temp file before rename
    } finally {
      ops.closeSync(fd);
    }
    ops.renameSync(temporary, filePath);
    fsyncDirectory(dirname(filePath), ops);
  } finally {
    ops.rmSync(temporary, { force: true });
  }
}

export interface AppendDurableOptions {
  /** File mode applied when creating a new log file (`0o644` by default). */
  mode?: number;
  /** Create parent directories recursively if absent (`true` by default). */
  createDir?: boolean;
  /** Directory mode passed to `mkdirSync(..., { recursive: true })` when creating parents. */
  dirMode?: number;
  /** Flush file contents (and parent directory on initial creation). Defaults to `true`. */
  fsync?: boolean;
  /** Fault-injection overrides for testing crash recovery. */
  fsOps?: DurableFsOps;
}

/**
 * Append `data` to `filePath` and flush the descriptor via `fsyncSync` before
 * returning (plus parent directory sync when first creating the file).
 */
export function appendDurable(
  filePath: string,
  data: string | Uint8Array,
  options: AppendDurableOptions = {},
): void {
  const ops = resolveOps(options.fsOps);
  const mode = options.mode ?? 0o644;
  const fsync = options.fsync ?? true;
  if (options.createDir ?? true) {
    ops.mkdirSync(
      dirname(filePath),
      options.dirMode !== undefined
        ? { recursive: true, mode: options.dirMode }
        : { recursive: true },
    );
  }
  const existed = ops.existsSync(filePath);
  const fd = ops.openSync(filePath, "a", mode);
  try {
    ops.writeFileSync(fd, data);
    if (fsync) ops.fsyncSync(fd); // sync appended bytes
  } finally {
    ops.closeSync(fd);
  }
  if (fsync && !existed) {
    fsyncDirectory(dirname(filePath), ops);
  }
}

export interface TornFinalLine {
  lineNumber: number;
  raw: string;
  error: string;
}

export type JsonlReadResult<T> =
  | { status: "ok"; records: T[] }
  | { status: "torn_final_line"; records: T[]; tornFinalLine: TornFinalLine };

/**
 * Read a JSONL log line by line:
 *  - Any malformed or schema-invalid interior line (or newline-terminated
 *    line) throws immediately so corruption is never hidden.
 *  - Only an unterminated final line (no trailing `\n`, as left by a crash
 *    mid-append) that fails parsing/validation is returned as the named
 *    recoverable state `status: "torn_final_line"` rather than silently
 *    dropped or conflated with a clean log.
 */
export function readJsonlDurable<T>(
  filePath: string,
  parseRecord: (raw: unknown, lineNumber: number) => T,
  label = basename(filePath),
): JsonlReadResult<T> {
  if (!existsSync(filePath)) return { status: "ok", records: [] };
  const content = readFileSync(filePath, "utf8");
  if (content.length === 0) return { status: "ok", records: [] };

  const endedWithNewline = content.endsWith("\n");
  const lines = content.split("\n");
  if (endedWithNewline) lines.pop();

  let lastNonEmptyIndex = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if ((lines[i] ?? "").trim().length > 0) {
      lastNonEmptyIndex = i;
      break;
    }
  }
  if (lastNonEmptyIndex === -1) return { status: "ok", records: [] };

  const records: T[] = [];
  for (let index = 0; index <= lastNonEmptyIndex; index++) {
    const line = lines[index] ?? "";
    if (line.trim().length === 0) continue;
    const lineNumber = index + 1;
    const isTornCandidate = index === lastNonEmptyIndex && !endedWithNewline;

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(line);
    } catch (error) {
      const reason = `${label}:${lineNumber} is not valid JSON: ${(error as Error).message}`;
      if (isTornCandidate) {
        return {
          status: "torn_final_line",
          records,
          tornFinalLine: { lineNumber, raw: line, error: reason },
        };
      }
      throw new Error(reason, { cause: error });
    }

    try {
      records.push(parseRecord(parsedJson, lineNumber));
    } catch (error) {
      const reason = (error as Error).message;
      if (isTornCandidate) {
        return {
          status: "torn_final_line",
          records,
          tornFinalLine: { lineNumber, raw: line, error: reason },
        };
      }
      throw error;
    }
  }

  return { status: "ok", records };
}
