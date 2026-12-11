import { EventEmitter } from "node:events";
import { realpathSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

// Retired or unfixed packages that google-auth-library and the MCP SDK pull in are
// replaced by stand-ins in vendor/ (pnpm overrides). Resolve each one the way its real
// consumer does, so a lost override fails here rather than quietly reinstalling the
// original package.
const from = (req: NodeJS.Require, dependency: string) =>
  createRequire(realpathSync(req.resolve(`${dependency}/package.json`)));
const runtime = createRequire(import.meta.url);
const googleAuth = from(runtime, "google-auth-library");
const jwaRequire = from(from(googleAuth, "jws"), "jwa");
const gaxiosRequire = from(googleAuth, "gaxios");
const onFinishedRequire = from(
  from(from(runtime, "@modelcontextprotocol/sdk"), "express"),
  "on-finished",
);

interface GaxiosLike {
  request(options: Record<string, unknown>): Promise<{ status: number; data: unknown }>;
}
const newGaxios = (): GaxiosLike =>
  new (googleAuth("gaxios") as { Gaxios: new () => GaxiosLike }).Gaxios();

const servers: Server[] = [];
async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ origin: string; port: number }> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, port };
}
/** gaxios reads the proxy environment on every request; these tests decide it themselves. */
function proxyEnv(proxy: string, nodeAppliesIt: boolean) {
  for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) {
    vi.stubEnv(name, "");
  }
  for (const name of ["NO_PROXY", "no_proxy", "NODE_OPTIONS"]) vi.stubEnv(name, "");
  vi.stubEnv("HTTPS_PROXY", proxy);
  vi.stubEnv("NODE_USE_ENV_PROXY", nodeAppliesIt ? "1" : "");
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  );
});

describe("vendor stand-ins", () => {
  it("jwa compares HMAC signatures with the built-in constant-time stand-in", () => {
    const path = realpathSync(jwaRequire.resolve("buffer-equal-constant-time"));
    expect(path).toContain("/vendor/buffer-equal-constant-time/");
    const bufferEqual = jwaRequire("buffer-equal-constant-time") as (
      a: unknown,
      b: unknown,
    ) => boolean;
    expect(bufferEqual(Buffer.from("abc"), Buffer.from("abc"))).toBe(true);
    expect(bufferEqual(Buffer.from("abc"), Buffer.from("abd"))).toBe(false);
    expect(bufferEqual(Buffer.from("abc"), Buffer.from("abcd"))).toBe(false);
    expect(bufferEqual("abc", "abc")).toBe(false);

    const hs256 = (
      jwaRequire("jwa") as (alg: string) => {
        sign(input: string, key: string): string;
        verify(input: string, signature: string, key: string): boolean;
      }
    )("HS256");
    const signature = hs256.sign("payload", "k1");
    expect(hs256.verify("payload", signature, "k1")).toBe(true);
    expect(hs256.verify("payload", signature, "k2")).toBe(false);

    const signatureBytes = Buffer.from(signature, "base64url");
    const malformedSignatures = {
      empty: "",
      truncated: signatureBytes.subarray(0, -1).toString("base64url"),
      oversized: Buffer.concat([signatureBytes, Buffer.from([0])]).toString("base64url"),
    };
    for (const [kind, malformed] of Object.entries(malformedSignatures)) {
      // Calling verify directly also fails the test if a length mismatch throws.
      expect(hs256.verify("payload", malformed, "k1"), `${kind} signature`).toBe(false);
    }
  });

  it("gaxios sends requests through Node's own fetch, which drops credentials on a cross-port redirect", async () => {
    expect(realpathSync(gaxiosRequire.resolve("node-fetch"))).toContain("/vendor/node-fetch/");
    proxyEnv("", false);
    const seen: Array<{ at: string; authorization?: string; cookie?: string }> = [];
    const other = await listen((req, res) => {
      seen.push({ at: "other port", ...pick(req) });
      res.setHeader("content-type", "application/json").end('{"landed":"other"}');
    });
    const first = await listen((req, res) => {
      if (req.url === "/same") {
        seen.push({ at: "same origin", ...pick(req) });
        res.setHeader("content-type", "application/json").end('{"landed":"same"}');
        return;
      }
      const location = req.url === "/to-same" ? "/same" : `${other.origin}/landed`;
      res.writeHead(302, { location }).end();
    });
    const headers = { authorization: "Bearer TOKEN", cookie: "session=1" };

    const crossPort = await newGaxios().request({ url: `${first.origin}/to-other`, headers });
    expect(crossPort.data).toEqual({ landed: "other" });
    const sameOrigin = await newGaxios().request({ url: `${first.origin}/to-same`, headers });
    expect(sameOrigin.data).toEqual({ landed: "same" });

    // Another port of the same host is another origin: the credentials stay behind.
    expect(seen).toEqual([
      { at: "other port" },
      { at: "same origin", authorization: "Bearer TOKEN", cookie: "session=1" },
    ]);
  });

  it("the fetch stand-in refuses an agent it cannot honour instead of ignoring it", async () => {
    const target = await listen((_req, res) => res.end("ok"));
    const url = `${target.origin}/`;

    proxyEnv("", false);
    await expect(newGaxios().request({ url, agent: new HttpsAgent() })).rejects.toThrow(
      /takes no custom agent/,
    );

    // With HTTPS_PROXY set, gaxios builds a proxy agent itself. Sending the request
    // directly would bypass the proxy, so it is refused unless Node applies the proxy.
    proxyEnv("http://127.0.0.1:9", false);
    await expect(newGaxios().request({ url })).rejects.toThrow(/NODE_USE_ENV_PROXY=1/);
    proxyEnv("http://127.0.0.1:9", true);
    expect((await newGaxios().request({ url })).status).toBe(200);
  });

  it("an ID token still comes back from the metadata server through the stand-in", async () => {
    proxyEnv("", false);
    const requests: Array<{ url?: string; flavor?: string }> = [];
    const metadata = await listen((req, res) => {
      requests.push({ url: req.url, flavor: String(req.headers["metadata-flavor"]) });
      res.setHeader("Metadata-Flavor", "Google").end("header.payload.signature");
    });
    vi.stubEnv("GCE_METADATA_HOST", `127.0.0.1:${metadata.port}`);
    const { Compute } = runtime("google-auth-library") as {
      Compute: new () => { fetchIdToken(audience: string): Promise<string> };
    };

    await expect(new Compute().fetchIdToken("https://upstream.example")).resolves.toBe(
      "header.payload.signature",
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.flavor).toBe("Google");
    expect(requests[0]?.url).toContain("/service-accounts/default/identity");
    expect(requests[0]?.url).toContain("audience=https://upstream.example");
  });

  it("on-finished learns which event fired first from the ee-first stand-in", async () => {
    expect(realpathSync(onFinishedRequire.resolve("ee-first"))).toContain("/vendor/ee-first/");
    const first = onFinishedRequire("ee-first") as (
      stuff: unknown,
      done: (...args: unknown[]) => void,
    ) => { (fn: (...args: unknown[]) => void): void; cancel(): void };

    const socket = new EventEmitter();
    const message = new EventEmitter();
    const calls: unknown[][] = [];
    first(
      [
        [socket, "error", "close"],
        [message, "end", "finish"],
      ],
      (...args) => calls.push(args),
    );
    expect(socket.listenerCount("error") + socket.listenerCount("close")).toBe(2);
    const failure = new Error("reset");
    socket.emit("error", failure, "extra");
    message.emit("finish");
    // Only the first event counts, and every listener is gone afterwards.
    expect(calls).toEqual([[failure, socket, "error", [failure, "extra"]]]);
    for (const [emitter, event] of [
      [socket, "error"],
      [socket, "close"],
      [message, "end"],
      [message, "finish"],
    ] as const) {
      expect(emitter.listenerCount(event), event).toBe(0);
    }

    const replaced: unknown[][] = [];
    const thunk = first([[message, "end"]], () => calls.push(["original"]));
    thunk((...args) => replaced.push(args));
    message.emit("end", "tail");
    expect(replaced).toEqual([[null, message, "end", ["tail"]]]);
    first([[message, "end"]], () => calls.push(["cancelled"])).cancel();
    message.emit("end");
    expect(calls).toHaveLength(1);
    expect(() => first("nope", () => {})).toThrow(TypeError);
    expect(() => first([[message]], () => {})).toThrow(TypeError);

    // And through its real consumer: on-finished reports a completed HTTP response once.
    const onFinished = onFinishedRequire("on-finished") as (
      res: ServerResponse,
      listener: (err: Error | null) => void,
    ) => void;
    const finished: Array<Error | null> = [];
    const server = await listen((_req, res) => {
      onFinished(res, (err) => finished.push(err));
      res.end("done");
    });
    expect(await (await fetch(`${server.origin}/`)).text()).toBe("done");
    await vi.waitFor(() => expect(finished).toEqual([null]));
  });
});

function pick(req: IncomingMessage): { authorization?: string; cookie?: string } {
  const { authorization, cookie } = req.headers;
  return { ...(authorization ? { authorization } : {}), ...(cookie ? { cookie } : {}) };
}
