import { describe, expect, it } from "vitest";
import { type WaitUntilOptions, waitUntil } from "./index.js";

describe("waitUntil", () => {
  it("resolves immediately when predicate is already truthy", async () => {
    let calls = 0;
    const value = await waitUntil(() => {
      calls += 1;
      return "ready";
    });
    expect(value).toBe("ready");
    expect(calls).toBe(1);
  });

  it("polls until an async predicate flips to true", async () => {
    let ticks = 0;
    const opts: WaitUntilOptions = { timeoutMs: 2_000, intervalMs: 1, label: "flip" };
    const value = await waitUntil(async () => {
      ticks += 1;
      await Promise.resolve();
      return ticks >= 4 ? { ticks } : false;
    }, opts);
    expect(value).toEqual({ ticks: 4 });
  });

  it("retries transient thrown errors and recovers once predicate passes", async () => {
    let attempts = 0;
    const value = await waitUntil(
      () => {
        attempts += 1;
        if (attempts < 3) {
          throw new Error("not ready yet");
        }
        return true;
      },
      { timeoutMs: 2_000, intervalMs: 1 },
    );
    expect(value).toBe(true);
    expect(attempts).toBe(3);
  });

  it("rejects with label and last error message when deadline expires", async () => {
    let error: Error | undefined;
    try {
      await waitUntil(
        () => {
          throw new Error("still broken");
        },
        { timeoutMs: 15, intervalMs: 1, label: "server ready" },
      );
    } catch (err) {
      error = err as Error;
    }
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toContain("waitUntil timed out after 15ms (server ready): still broken");
    expect((error?.cause as Error | undefined)?.message).toBe("still broken");
  });

  it("rejects without cause when predicate only returns false", async () => {
    await expect(
      waitUntil(() => false, { timeoutMs: 10, intervalMs: 1, label: "never" }),
    ).rejects.toThrow("waitUntil timed out after 10ms (never)");
  });

  it("validates timeoutMs and intervalMs options", async () => {
    await expect(waitUntil(() => true, { timeoutMs: -1 })).rejects.toThrow(RangeError);
    await expect(waitUntil(() => true, { intervalMs: 0 })).rejects.toThrow(RangeError);
    await expect(waitUntil(() => true, { timeoutMs: Number.NaN })).rejects.toThrow(RangeError);
  });
});
