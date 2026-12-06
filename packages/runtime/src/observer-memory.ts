import { normalizeEnv, type RuntimeEnv } from "./config.js";
import type { ExecutionRecord, Observer } from "./observability.js";

/** Default ring capacity for `InMemoryObserver` when no explicit limit is given. */
export const DEFAULT_IN_MEMORY_OBSERVER_CAPACITY = 1000;

export interface InMemoryObserverOptions {
  /** Maximum retained execution records before evicting oldest entries. */
  maxRecords?: number;
}

/**
 * Bounded circular buffer of execution records — used by tests and local dev
 * `/metrics`. Keeps the `records` array API (oldest retained to newest) while
 * capping heap usage and counting every evicted record in `dropped`.
 */
export class InMemoryObserver implements Observer {
  readonly capacity: number;
  private readonly ring: Array<ExecutionRecord | undefined>;
  private head = 0;
  private size = 0;
  private totalCount = 0;
  /** Number of oldest execution records evicted because the ring was full. */
  dropped = 0;

  constructor(options: number | InMemoryObserverOptions = DEFAULT_IN_MEMORY_OBSERVER_CAPACITY) {
    const raw =
      typeof options === "number"
        ? options
        : (options.maxRecords ?? DEFAULT_IN_MEMORY_OBSERVER_CAPACITY);
    if (!Number.isInteger(raw) || raw < 1) {
      throw new RangeError(`InMemoryObserver maxRecords must be a positive integer, got ${raw}`);
    }
    this.capacity = raw;
    this.ring = new Array<ExecutionRecord | undefined>(raw);
  }

  onRecord(record: ExecutionRecord): void {
    this.totalCount++;
    if (this.size < this.capacity) {
      this.ring[(this.head + this.size) % this.capacity] = record;
      this.size++;
      return;
    }
    // Ring full: overwrite the oldest entry and advance the head pointer.
    this.ring[this.head] = record;
    this.head = (this.head + 1) % this.capacity;
    this.dropped++;
  }

  /** Retained records in chronological order (at most `capacity` entries). */
  get records(): ExecutionRecord[] {
    const out: ExecutionRecord[] = [];
    for (let i = 0; i < this.size; i++) {
      const entry = this.ring[(this.head + i) % this.capacity];
      if (entry !== undefined) out.push(entry);
    }
    return out;
  }

  /** Total records observed (retained + dropped), matching spool and metrics. */
  get count(): number {
    return this.totalCount;
  }
}

/** Minimal operation projection needed at boot to decide whether a bundle mutates state. */
export interface ObservableOperationSummary {
  readonly state: string;
  readonly effect: {
    readonly kind: string;
    readonly class?: string;
  };
}

/**
 * True when the bundle exposes at least one executable mutation: an approved
 * operation whose effect is not read-only (`effect.kind !== "read"` or an
 * explicit non-`read` `effect.class`). Unapproved operations are never served.
 */
export function hasExecutableMutation(operations: readonly ObservableOperationSummary[]): boolean {
  return operations.some(
    (operation) =>
      operation.state === "approved" &&
      (operation.effect.kind !== "read" ||
        (operation.effect.class !== undefined && operation.effect.class !== "read")),
  );
}

/**
 * Refusal raised at boot when a non-dev runtime with executable mutations
 * tries to serve using the in-memory execution-record observer.
 */
export class MemoryExporterRefusedError extends Error {
  readonly code: "runtime/memory_exporter_refused";
  readonly env: RuntimeEnv;

  constructor(env: RuntimeEnv) {
    super(
      `Refusing to start with the in-memory execution-record exporter in "${env}" because this bundle exposes approved mutating operations. Configure a real exporter via ANVIL_OTEL_EXPORTER (stdout, otlp, or cloud_trace), or set ANVIL_ENV=dev for local development.`,
    );
    this.name = "MemoryExporterRefusedError";
    this.code = "runtime/memory_exporter_refused";
    this.env = env;
  }
}

/**
 * Refuse the memory exporter outside `dev` whenever the bundle has an approved
 * mutating operation. Consumes normalized `config.env` (`dev | staging | prod`),
 * never raw `process.env.ANVIL_ENV`, so an unset `ANVIL_ENV` (normalized to
 * `prod`) fails closed.
 */
export function assertMemoryExporterAllowed(env: RuntimeEnv | string, hasMutation: boolean): void {
  const normalized = normalizeEnv(env);
  if (normalized !== "dev" && hasMutation) {
    throw new MemoryExporterRefusedError(normalized);
  }
}
