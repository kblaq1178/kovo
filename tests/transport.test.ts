import http from "node:http";
import net from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/lib/kovo/config";
import {
  CLOSED_SOCKS5_URL,
  EgressLedger,
  KovoConfigError,
  KovoFailClosedError,
  KovoTransport,
  LocalMixnetHarness,
  TRANSPORT_LABELS,
  parseEchoIp,
  parseSocks5hUrl,
  probeSocks5,
  resolveTransport,
  runFailClosedKillSwitch,
  type KillSwitchFlow,
  type TransportStatus,
} from "../src/lib/kovo/transport/index";

// A local destination that counts every request that reaches it.
let server: http.Server;
let base = "";
let hits = 0;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits += 1;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ip: req.socket.remoteAddress?.replace(/^::ffff:/, "") }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const harnesses: LocalMixnetHarness[] = [];
async function harness(latencyMs: [number, number] = [0, 0]) {
  const h = new LocalMixnetHarness({ latencyMs });
  harnesses.push(h);
  await h.start();
  return h;
}
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.stop();
});

const echo = () => `${base}/ip`;
const localhostUrl = () => base.replace("127.0.0.1", "localhost");

describe("socks5h:// only", () => {
  it("refuses socks5:// (local DNS) and other schemes", () => {
    expect(() => parseSocks5hUrl("socks5://127.0.0.1:1080")).toThrow(KovoConfigError);
    expect(() => parseSocks5hUrl("socks5://127.0.0.1:1080")).toThrow(/resolves DNS on this machine/);
    expect(() => parseSocks5hUrl("socks4a://127.0.0.1:1080")).toThrow(KovoConfigError);
    expect(() => parseSocks5hUrl("http://127.0.0.1:1080")).toThrow(KovoConfigError);
    expect(parseSocks5hUrl("socks5h://127.0.0.1:1080")).toMatchObject({ host: "127.0.0.1", port: 1080 });
  });

  it("refuses a socks5:// Nym URL before any request is made", async () => {
    await expect(
      resolveTransport({ selection: "nym", socks5Url: "socks5://127.0.0.1:1080", requireLiveNym: false, ipEchoUrl: echo() }),
    ).rejects.toThrow(KovoConfigError);
  });
});

describe("SOCKS5 probe", () => {
  it("detects closed ports, real SOCKS5 servers, and non-SOCKS servers", async () => {
    expect((await probeSocks5("127.0.0.1", 1)).reachable).toBe(false);
    const h = await harness();
    expect((await probeSocks5("127.0.0.1", h.port)).reachable).toBe(true);
    const port = Number(new URL(base).port);
    expect((await probeSocks5("127.0.0.1", port, 1000)).reachable).toBe(false);
  });
});

describe("Local Mixnet Proxy Harness", () => {
  it("is only used when explicitly selected, and is labelled as the harness", async () => {
    const h = await harness();
    const { status } = await resolveTransport({ selection: "harness", socks5Url: "unused", requireLiveNym: false, ipEchoUrl: echo(), harness: h });
    expect(status.state).toBe("harness");
    expect(status.label).toBe("Local Mixnet Proxy Harness");
    expect(status.claimsNymExit).toBe(false);
    expect(status.usable).toBe(true);
    expect(status.detail).toMatch(/not Nym/);
  });

  it("carries real requests, sends hostnames to the proxy (remote DNS), and adds latency", async () => {
    const h = await harness([60, 60]);
    const { status, ledger } = await resolveTransport({ selection: "harness", socks5Url: "", requireLiveNym: false, ipEchoUrl: echo(), harness: h });
    const t = new KovoTransport({ mode: "kovo", status, ledger });
    const before = hits;
    const res = await t.request(`${localhostUrl()}/ip`, {}, { flow: "rpc" });
    expect(res.status).toBe(200);
    expect(hits).toBe(before + 1);
    expect(res.durationMs).toBeGreaterThanOrEqual(55);
    expect(h.connects.at(-1)).toMatchObject({ host: "localhost", addressType: "domain", outcome: "connected" });
    expect(ledger.localDnsQueriesInKovoMode).toBe(0);
    expect(ledger.directEgressAttemptsInKovoMode).toBe(0);
    expect(ledger.records.at(-1)).toMatchObject({ route: "harness", flow: "rpc", ok: true });
  });

  it("KOVO_REQUIRE_LIVE_NYM=1 refuses the harness and nothing is sent", async () => {
    const h = await harness();
    const { status } = await resolveTransport({ selection: "harness", socks5Url: "", requireLiveNym: true, ipEchoUrl: echo(), harness: h });
    expect(status.usable).toBe(false);
    const t = new KovoTransport({ mode: "kovo", status });
    const before = hits;
    const err = await t.request(echo()).catch((e) => e);
    expect(err).toBeInstanceOf(KovoFailClosedError);
    expect(err.reason).toBe("live-nym-required");
    expect(hits).toBe(before);
    expect(h.connects.length).toBe(0);
  });
});

describe("Nym transport: fail closed, never switch", () => {
  it("unreachable Nym: every request refused, no harness started, nothing sent", async () => {
    const r = await resolveTransport({ selection: "nym", socks5Url: CLOSED_SOCKS5_URL, requireLiveNym: false, ipEchoUrl: echo() });
    expect(r.status.state).toBe("unreachable");
    expect(r.status.label).toBe(TRANSPORT_LABELS.unreachable);
    expect(r.status.usable).toBe(false);
    expect(r.harness).toBeNull();
    const t = new KovoTransport({ mode: "kovo", status: r.status, ledger: r.ledger });
    const before = hits;
    for (const flow of ["paid-data", "rpc", "swap"] as const) {
      const err = await t.request(echo(), {}, { flow }).catch((e) => e);
      expect(err).toBeInstanceOf(KovoFailClosedError);
      expect(err.reason).toBe("proxy-unreachable");
    }
    expect(hits).toBe(before);
    expect(r.ledger.directEgressAttemptsInKovoMode).toBe(0);
    expect(r.ledger.records.filter((x) => !x.exception)).toHaveLength(0);
  });

  it("a SOCKS5 proxy whose exit IP equals the direct IP is not labelled Nym and is refused", async () => {
    const daemon = await harness(); // stands in for "some local SOCKS5 proxy that is not Nym"
    const r = await resolveTransport({ selection: "nym", socks5Url: daemon.url, requireLiveNym: false, ipEchoUrl: echo() });
    expect(r.status.directIp).toBe("127.0.0.1");
    expect(r.status.exitIp).toBe("127.0.0.1");
    expect(r.status.ipsDiffer).toBe(false);
    expect(r.status.state).toBe("nym-not-verified");
    expect(r.status.label).not.toMatch(/Live Nym|Harness/);
    expect(r.status.claimsNymExit).toBe(false);
    expect(r.status.usable).toBe(false);
    const t = new KovoTransport({ mode: "kovo", status: r.status });
    const connectsBefore = daemon.connects.length;
    const err = await t.request(echo()).catch((e) => e);
    expect(err.reason).toBe("nym-not-verified");
    expect(daemon.connects.length).toBe(connectsBefore);
  });

  it("labels Live Nym Mixnet only when the exit IP differs from the direct IP", async () => {
    const daemon = await harness();
    const differ = await resolveTransport({
      selection: "nym", socks5Url: daemon.url, requireLiveNym: true, ipEchoUrl: echo(),
      ipProbe: { direct: async () => "198.51.100.7", viaProxy: async () => "203.0.113.9" },
    });
    expect(differ.status).toMatchObject({ state: "live-nym", label: "Live Nym Mixnet", usable: true, claimsNymExit: true, ipsDiffer: true });

    const same = await resolveTransport({
      selection: "nym", socks5Url: daemon.url, requireLiveNym: false, ipEchoUrl: echo(),
      ipProbe: { direct: async () => "198.51.100.7", viaProxy: async () => "198.51.100.7" },
    });
    expect(same.status.state).toBe("nym-not-verified");

    const unmeasured = await resolveTransport({
      selection: "nym", socks5Url: daemon.url, requireLiveNym: false, ipEchoUrl: echo(),
      ipProbe: { direct: async () => "198.51.100.7", viaProxy: async () => null },
    });
    expect(unmeasured.status.state).toBe("nym-not-verified");
    expect(unmeasured.status.detail).toMatch(/no exit IP/);
  });

  it("if live Nym drops mid-session, the next request is refused, not sent directly", async () => {
    const daemon = await harness();
    const { status, ledger } = await resolveTransport({
      selection: "nym", socks5Url: daemon.url, requireLiveNym: true, ipEchoUrl: echo(),
      ipProbe: { direct: async () => "198.51.100.7", viaProxy: async () => "203.0.113.9" },
    });
    const t = new KovoTransport({ mode: "kovo", status, ledger });
    expect((await t.request(echo(), {}, { flow: "rpc" })).status).toBe(200);
    expect(ledger.records.at(-1)?.route).toBe("mixnet");
    await daemon.stop();
    const before = hits;
    const err = await t.request(echo(), {}, { flow: "rpc" }).catch((e) => e);
    expect(err).toBeInstanceOf(KovoFailClosedError);
    expect(err.reason).toBe("proxy-unreachable");
    expect(hits).toBe(before);
    expect(ledger.directEgressAttemptsInKovoMode).toBe(0);
  });

  it("a proxy failure during the request is refused and not retried directly", async () => {
    const h = await harness();
    const { status, ledger } = await resolveTransport({ selection: "harness", socks5Url: "", requireLiveNym: false, ipEchoUrl: echo(), harness: h });
    const t = new KovoTransport({ mode: "kovo", status, ledger });
    const err = await t.request("http://127.0.0.1:1/x").catch((e) => e); // proxy cannot reach destination
    expect(err).toBeInstanceOf(KovoFailClosedError);
    expect(err.reason).toBe("in-flight-failure");
    expect(ledger.records.filter((r) => r.route === "clearnet")).toHaveLength(0);
  });
});

describe("direct egress guard", () => {
  it("counts and refuses any direct request made while a Kovo-mode request is running", async () => {
    const h = await harness();
    const { status, ledger } = await resolveTransport({ selection: "harness", socks5Url: "", requireLiveNym: false, ipEchoUrl: echo(), harness: h });
    const kovo = new KovoTransport({ mode: "kovo", status, ledger });
    const direct = new KovoTransport({ mode: "direct", status });
    const before = hits;
    const err = await kovo.guard(() => direct.request(echo())).catch((e) => e);
    expect(err).toBeInstanceOf(KovoFailClosedError);
    expect(err.reason).toBe("direct-egress-blocked");
    expect(ledger.directEgressAttemptsInKovoMode).toBe(1);
    expect(hits).toBe(before);
  });

  it("Direct mode sends over clearnet and records it", async () => {
    const t = new KovoTransport({ mode: "direct", status: {} as TransportStatus });
    const res = await t.request(echo(), {}, { flow: "paid-data" });
    expect(parseEchoIp(res.body)).toBe("127.0.0.1");
    expect(t.ledger.records.at(-1)).toMatchObject({ route: "clearnet", flow: "paid-data", ok: true });
  });
});

describe("lost-connection test mechanics (full flows are tested in flows.test.ts)", () => {
  const urls = () => ({ alphaUrl: `${base}/api/v1/alpha`, rpcUrl: `${base}/rpc`, bep322Url: `${base}/api/v1/bep322` });
  const transportProbeFlows = (u: ReturnType<typeof urls>): KillSwitchFlow[] => [
    { flow: "paid-data", description: "GET seller", run: (t) => t.request(u.alphaUrl) },
    { flow: "rpc", description: "POST rpc", run: (t) => t.request(u.rpcUrl, { method: "POST", body: "{}" }) },
    { flow: "swap", description: "POST bep322", run: (t) => t.request(u.bep322Url, { method: "POST", body: "{}" }) },
  ];

  it("refuses all three flows with zero direct fallbacks", async () => {
    const before = hits;
    const r = await runFailClosedKillSwitch(transportProbeFlows(urls()));
    expect(r.closedEndpoint).toBe("socks5h://127.0.0.1:1");
    expect(r.endpointReachable).toBe(false);
    expect(r.results.map((x) => x.flow)).toEqual(["paid-data", "rpc", "swap"]);
    for (const x of r.results) {
      expect(x.refused).toBe(true);
      expect(x.errorName).toBe("KovoFailClosedError");
      expect(x.directFallback).toBe(false);
    }
    expect(r.summary).toBe("3/3 refused · 0 direct fallbacks");
    expect(r.passed).toBe(true);
    expect(hits).toBe(before);
  });

  it("detects a flow that tries to fall back to a direct connection", async () => {
    const leaky: KillSwitchFlow = {
      flow: "rpc",
      description: "buggy flow that retries directly",
      run: async (t) => {
        try {
          return await t.request(urls().rpcUrl);
        } catch {
          return new KovoTransport({ mode: "direct", status: t.status }).request(urls().rpcUrl);
        }
      },
    };
    const before = hits;
    const r = await runFailClosedKillSwitch([leaky]);
    expect(r.results[0]).toMatchObject({ refused: true, directFallback: true });
    expect(r.passed).toBe(false);
    expect(hits).toBe(before); // the guard blocked it before anything left
  });
});

describe("config", () => {
  it("defaults to the Nym transport and only selects the harness explicitly", () => {
    expect(loadConfig({}).transport).toBe("nym");
    expect(loadConfig({ KOVO_TRANSPORT: "harness" }).transport).toBe("harness");
    expect(() => loadConfig({ KOVO_TRANSPORT: "direct" })).toThrow(/KOVO_TRANSPORT/);
    expect(loadConfig({}).nymSocks5Url).toBe("socks5h://127.0.0.1:1080");
    expect(loadConfig({ KOVO_REQUIRE_LIVE_NYM: "1" }).requireLiveNym).toBe(true);
  });

  it("parses echo responses", () => {
    expect(parseEchoIp('{"ip":"203.0.113.9"}')).toBe("203.0.113.9");
    expect(parseEchoIp("2001:db8::1\n")).toBe("2001:db8::1");
    expect(() => parseEchoIp("<html>")).toThrow();
  });
});

describe("DNS retry: direct comparison only", () => {
  it("a direct request retries a failed name lookup at most twice and records it", async () => {
    const t = new KovoTransport({ mode: "direct", status: {} as TransportStatus });
    const err = await t.request("http://kovo-name-that-does-not-exist.invalid/").catch((e) => e);
    expect((err as NodeJS.ErrnoException).code).toMatch(/ENOTFOUND|EAI_AGAIN/);
    expect(t.ledger.directDnsRetries).toBe(2);
    expect(t.ledger.records.at(-1)).toMatchObject({ route: "clearnet", ok: false, dnsRetries: 2 });
  }, 20_000);

  it("Kovo mode never retries directly: a dead proxy is refused once, with no DNS retry and no direct request", async () => {
    const r = await resolveTransport({ selection: "nym", socks5Url: CLOSED_SOCKS5_URL, requireLiveNym: false, ipEchoUrl: echo() });
    const t = new KovoTransport({ mode: "kovo", status: r.status, ledger: r.ledger });
    const err = await t.request("http://kovo-name-that-does-not-exist.invalid/").catch((e) => e);
    expect(err).toBeInstanceOf(KovoFailClosedError);
    expect(r.ledger.directDnsRetries).toBe(0);
    expect(r.ledger.records.filter((x) => x.route === "clearnet")).toHaveLength(0);
  });
});
