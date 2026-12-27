import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { identityFromPrivateKey } from "../src/lib/kovo/crypto/identity.js";
import { fromHex } from "../src/lib/kovo/crypto/keys.js";
import { startLocalProxy, type RunningProxy } from "../src/proxy/server.js";
import { createKovoClient } from "../src/sdk/index.js";
import { startEcho, startMockBsc, type MockBsc } from "./helpers/mock-bsc.js";

const identity = identityFromPrivateKey(fromHex(`0x${"8d".repeat(32)}`));
let bsc: MockBsc;
let echo: Awaited<ReturnType<typeof startEcho>>;
let proxy: RunningProxy;
let downProxy: RunningProxy;
const lh = (u: string) => u.replace("127.0.0.1", "localhost");

beforeAll(async () => {
  bsc = await startMockBsc();
  echo = await startEcho();
  const common = { identity, rpcUrl: lh(bsc.mainnetUrl), testnetRpcUrl: lh(bsc.testnetUrl), ipEchoUrl: lh(echo.url) };
  proxy = await startLocalProxy({ port: 0, allowHttpForward: true, ...common, transport: "harness", harnessLatencyMs: [0, 0] });
  downProxy = await startLocalProxy({ port: 0, ...common, transport: "nym", socks5Url: "socks5h://127.0.0.1:1" });
});
afterAll(async () => {
  await proxy.close();
  await downProxy.close();
  await bsc.close();
  await echo.close();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const post = (p: RunningProxy, path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${p.url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("local proxy", () => {
  it("listens on 127.0.0.1 and answers /status", async () => {
    expect(proxy.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const r = await fetch(`${proxy.url}/status`);
    const b = await j(r);
    expect(r.status).toBe(200);
    expect(b.status.label).toBe("Local Mixnet Proxy Harness");
    expect(b.wallet).not.toBe(identity.address);
  });

  it("rejects requests addressed to another host name (DNS-rebinding guard)", async () => {
    const status = await new Promise<number>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: proxy.port, path: "/status", headers: { host: "evil.example" } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      }).on("error", reject);
    });
    expect(status).toBe(403);
  });

  it("GET /alpha pays with the proxy's spending wallet", async () => {
    const b = await j(fetch(`${proxy.url}/alpha`));
    const s = await j(fetch(`${proxy.url}/status`));
    expect(b.ok).toBe(true);
    expect(b.receipt.payer).toBe(s.wallet);
    expect(b.sellerObserved.identifyingHeaders).toEqual({});
  });

  it("POST /rpc passes JSON-RPC through Kovo and never forwards the agent's headers", async () => {
    bsc.requests.length = 0;
    const r = await post(proxy, "/rpc", { jsonrpc: "2.0", id: 9, method: "eth_chainId", params: [] }, { "x-agent-id": "agent-007", "user-agent": "my-bot/1.0" });
    expect(await j(r)).toEqual({ jsonrpc: "2.0", id: 9, result: "0x38" });
    expect(bsc.requests[0]!.headers["x-agent-id"]).toBeUndefined();
    expect(bsc.requests[0]!.headers["user-agent"]).toBeUndefined();
    const t = await j(post(proxy, "/rpc?chain=testnet", { method: "eth_chainId" }));
    expect(t.result).toBe("0x61");
    const e = await j(post(proxy, "/rpc", { method: "eth_nope" }));
    expect(e.error.code).toBe(-32601);
  });

  it("POST /swap runs the trade dry run", async () => {
    const b = await j(post(proxy, "/swap", { amountInWei: "1000000000000000" }));
    expect(b).toMatchObject({ ok: true, broadcast: false, note: "Signed dry run, not broadcast." });
  });

  it("POST /forward accepts only https by default and removes identifying headers", async () => {
    const strict = await startLocalProxy({ port: 0, client: proxy.client });
    try {
      const r = await post(strict, "/forward", { url: echo.url });
      expect(r.status).toBe(400);
      expect((await j(r)).message).toMatch(/https/);
    } finally {
      await strict.close();
    }
    const ok = await j(post(proxy, "/forward", { url: lh(echo.url), headers: { "x-agent-id": "a", cookie: "c=1", accept: "*/*" } }));
    expect(ok.status).toBe(200);
    expect(ok.removedHeaders).toEqual(expect.arrayContaining(["x-agent-id", "cookie"]));
  });

  it("answers bad input with 400 and unknown paths with 404", async () => {
    const bad = await fetch(`${proxy.url}/rpc`, { method: "POST", body: "not json" });
    expect(bad.status).toBe(400);
    expect((await fetch(`${proxy.url}/nope`)).status).toBe(404);
  });
});

describe("local proxy when Nym is unreachable", () => {
  it("fails closed on every endpoint with HTTP 503 and failClosed: true, sending nothing", async () => {
    const before = bsc.requests.length;
    const st = await j(fetch(`${downProxy.url}/status`));
    expect(st.status.usable).toBe(false);
    for (const r of [
      await fetch(`${downProxy.url}/alpha`),
      await post(downProxy, "/rpc", { method: "eth_blockNumber" }),
      await post(downProxy, "/swap", {}),
      await post(downProxy, "/forward", { url: "https://example.invalid/" }),
    ]) {
      expect(r.status).toBe(503);
      expect(await j(r)).toMatchObject({ failClosed: true, error: "KovoFailClosedError" });
    }
    expect(bsc.requests.length).toBe(before);
  });

  it("is always Kovo mode", async () => {
    const d = createKovoClient({ mode: "direct", identity });
    await expect(startLocalProxy({ port: 0, client: d })).rejects.toThrow(/always runs in Kovo mode/);
    await d.close();
  });
});
