export interface WaitUntilOptions {
  /** Maximum time to wait in milliseconds before failing. Defaults to 5000. */
  timeoutMs?: number;
  /** Poll interval in milliseconds between predicate checks. Defaults to 10. */
  intervalMs?: number;
  /** Optional label included in timeout errors to aid diagnosis. */
  label?: string;
}

/**
 * Poll `predicate` until it returns a truthy value or `timeoutMs` elapses.
 * Rejects with an informative error (including the last predicate error cause,
 * if any) instead of using fixed-duration `setTimeout` sleeps in tests.
 */
export async function waitUntil<T>(
  predicate: () => T | Promise<T>,
  options: WaitUntilOptions = {},
): Promise<Exclude<T, false | null | undefined | 0 | "">> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const intervalMs = options.intervalMs ?? 10;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new RangeError(
      `waitUntil: timeoutMs must be a non-negative finite number, got ${timeoutMs}`,
    );
  }
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new RangeError(
      `waitUntil: intervalMs must be a positive finite number, got ${intervalMs}`,
    );
  }

  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;

  while (true) {
    try {
      const value = await predicate();
      if (value) {
        return value as Exclude<T, false | null | undefined | 0 | "">;
      }
      lastError = undefined;
    } catch (error) {
      lastError = error;
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      break;
    }

    const waitMs = Math.min(intervalMs, remaining);
    await new Promise<void>((resolve) => {
      globalThis.setTimeout(resolve, waitMs);
    });
  }

  const suffix = options.label ? ` (${options.label})` : "";
  if (lastError !== undefined) {
    const detail = lastError instanceof Error ? lastError.message : String(lastError);
    throw new Error(`waitUntil timed out after ${timeoutMs}ms${suffix}: ${detail}`, {
      cause: lastError,
    });
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms${suffix}`);
}
