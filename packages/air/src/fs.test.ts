import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendDurable, readJsonlDurable, writeFileAtomic } from "./fs.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "anvil-air-fs-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

describe("writeFileAtomic", () => {
  it("writes via temporary file, fsyncs descriptor before rename, fsyncs directory after rename, and cleans up", () => {
    const dir = tempDir();
    const target = join(dir, "nested", "state.json");
    const events: string[] = [];

    writeFileAtomic(target, '{"ok":1}\n', {
      mode: 0o600,
      dirMode: 0o700,
      fsOps: {
        openSync(p, flags, mode) {
          events.push(`open:${String(flags)}:${String(p).includes(".tmp") ? "tmp" : "dir"}`);
          return openSync(p, flags, mode);
        },
        writeFileSync(fd, data) {
          events.push("write");
          return writeFileSync(fd, data);
        },
        fsyncSync(fd) {
          events.push("fsync");
          return fsyncSync(fd);
        },
        closeSync(fd) {
          events.push("close");
          return closeSync(fd);
        },
        renameSync(from, to) {
          events.push(`rename:${String(from).includes(".tmp") ? "tmp" : "other"}`);
          return renameSync(from, to);
        },
      },
    });

    expect(readFileSync(target, "utf8")).toBe('{"ok":1}\n');
    expect(statSync(target).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, "nested"))).toEqual(["state.json"]);
    expect(events).toEqual([
      "open:wx:tmp",
      "write",
      "fsync",
      "close",
      "rename:tmp",
      "open:r:dir",
      "fsync",
      "close",
    ]);
  });

  it("leaves the previous file byte-for-byte intact and removes temp file after a mid-write crash", () => {
    const dir = tempDir();
    const target = join(dir, "state.json");
    writeFileAtomic(target, '{"generation":1,"valid":true}\n');

    expect(() =>
      writeFileAtomic(target, '{"generation":2,"valid":true}\n', {
        fsOps: {
          writeFileSync(fd, data) {
            // Write only half the payload, then crash before fsync/rename.
            const partial = String(data).slice(0, 10);
            writeFileSync(fd, partial);
            throw new Error("EIO: simulated crash mid-write");
          },
        },
      }),
    ).toThrow(/simulated crash mid-write/);

    expect(readFileSync(target, "utf8")).toBe('{"generation":1,"valid":true}\n');
    expect(readdirSync(dir)).toEqual(["state.json"]);
  });

  it("leaves the previous file intact if rename crashes", () => {
    const dir = tempDir();
    const target = join(dir, "state.json");
    writeFileAtomic(target, '{"generation":1}\n');

    expect(() =>
      writeFileAtomic(target, '{"generation":2}\n', {
        fsOps: {
          renameSync() {
            throw new Error("EIO: simulated crash on rename");
          },
        },
      }),
    ).toThrow(/simulated crash on rename/);

    expect(readFileSync(target, "utf8")).toBe('{"generation":1}\n');
    expect(readdirSync(dir)).toEqual(["state.json"]);
  });
});

describe("appendDurable and readJsonlDurable", () => {
  it("appends records with fsync on each append and reads empty/valid logs cleanly", () => {
    const dir = tempDir();
    const log = join(dir, "sub", "events.jsonl");

    expect(readJsonlDurable(log, (raw) => raw)).toEqual({ status: "ok", records: [] });

    let fsyncCalls = 0;
    appendDurable(log, `${JSON.stringify({ id: 1 })}\n`, {
      mode: 0o600,
      fsOps: {
        fsyncSync(fd) {
          fsyncCalls += 1;
          return fsyncSync(fd);
        },
      },
    });
    // First append syncs both the file descriptor and the newly created parent directory.
    expect(fsyncCalls).toBe(2);
    expect(statSync(log).mode & 0o777).toBe(0o600);

    appendDurable(log, `${JSON.stringify({ id: 2 })}\n`, {
      fsOps: {
        fsyncSync(fd) {
          fsyncCalls += 1;
          return fsyncSync(fd);
        },
      },
    });
    expect(fsyncCalls).toBe(3);

    expect(readJsonlDurable<{ id: number }>(log, (raw) => raw as { id: number })).toEqual({
      status: "ok",
      records: [{ id: 1 }, { id: 2 }],
    });
  });

  it("reports a torn final line after a crash mid-append without silently dropping it", () => {
    const dir = tempDir();
    const log = join(dir, "events.jsonl");
    appendDurable(log, `${JSON.stringify({ id: 1 })}\n`);
    appendDurable(log, `${JSON.stringify({ id: 2 })}\n`);

    expect(() =>
      appendDurable(log, `${JSON.stringify({ id: 3, detail: "long payload" })}\n`, {
        fsOps: {
          writeFileSync(fd, data) {
            writeFileSync(fd, String(data).slice(0, 12));
            throw new Error("EIO: power loss mid-append");
          },
        },
      }),
    ).toThrow(/power loss mid-append/);

    const result = readJsonlDurable<{ id: number }>(log, (raw) => raw as { id: number });
    expect(result.status).toBe("torn_final_line");
    expect(result.records).toEqual([{ id: 1 }, { id: 2 }]);
    if (result.status === "torn_final_line") {
      expect(result.tornFinalLine.lineNumber).toBe(3);
      expect(result.tornFinalLine.raw).toBe('{"id":3,"det');
      expect(result.tornFinalLine.error).toContain("events.jsonl:3 is not valid JSON");
    }
    expect(existsSync(log)).toBe(true);
  });

  it("reports a torn schema-invalid unterminated final line rather than dropping it", () => {
    const dir = tempDir();
    const log = join(dir, "events.jsonl");
    appendDurable(log, `${JSON.stringify({ id: 1 })}\n`);
    writeFileSync(log, '{"id":"wrong-type"}', { flag: "a" });

    const result = readJsonlDurable<{ id: number }>(log, (raw, lineNumber) => {
      const obj = raw as { id?: unknown };
      if (typeof obj?.id !== "number") {
        throw new Error(`events.jsonl:${lineNumber} expected numeric id`);
      }
      return { id: obj.id };
    });

    expect(result.status).toBe("torn_final_line");
    expect(result.records).toEqual([{ id: 1 }]);
    if (result.status === "torn_final_line") {
      expect(result.tornFinalLine.lineNumber).toBe(2);
      expect(result.tornFinalLine.error).toContain("expected numeric id");
    }
  });

  it("always throws on malformed interior lines and newline-terminated malformed lines", () => {
    const dir = tempDir();
    const interiorCorrupt = join(dir, "interior.jsonl");
    writeFileSync(interiorCorrupt, '{"id":1}\n{not json}\n{"id":3}\n', "utf8");
    expect(() => readJsonlDurable(interiorCorrupt, (raw) => raw)).toThrow(
      /interior\.jsonl:2 is not valid JSON/,
    );

    const terminatedMalformed = join(dir, "terminated.jsonl");
    writeFileSync(terminatedMalformed, '{"id":1}\n{not json}\n', "utf8");
    expect(() => readJsonlDurable(terminatedMalformed, (raw) => raw)).toThrow(
      /terminated\.jsonl:2 is not valid JSON/,
    );
  });
});
