/**
 * The live-run rules, using real harness runs given the addresses a live Nym run produces:
 * IPv4 and IPv6, every sample, and verification of what the services saw.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { identityFromPrivateKey } from "../src/lib/kovo/crypto/identity";
import { fromHex } from "../src/lib/kovo/crypto/keys";
import { startDemoServer, type DemoServer } from "../src/lib/kovo/demo-server";
import { runComparison, type FlowRun, type FlowUrls } from "../src/lib/kovo/flows";
import { buildProofReport, type ProofInput } from "../src/lib/kovo/proof";
import { MASKED_IP, prepareProofReport, redactIps } from "../src/lib/kovo/proof-render";
import { normalizeIp } from "../src/lib/kovo/scrub";
import { EgressLedger, KovoTransport, LocalMixnetHarness, resolveTransport, runFailClosedKillSwitch, type TransportStatus } from "../src/lib/kovo/transport";
import { killSwitchFlows } from "../src/lib/kovo/flows";
import { startEcho, startMockBsc, type MockBsc } from "./helpers/mock-bsc";

const identity = identityFromPrivateKey(fromHex(`0x${"9e".repeat(32)}`));
const HOME4 = "203.0.113.17", HOME6a = "2a02:c7c:1234::10", HOME6b = "2a02:c7c:1234::11";
const EXIT4 = "141.227.135.132", EXIT6 = "2001:41d0:ab04::4:0:79";
let demo: DemoServer, bsc: MockBsc, echo: Awaited<ReturnType<typeof startEcho>>, harness: LocalMixnetHarness, urls: FlowUrls;
let base: ProofInput["comparisons"];
let kill: Awaited<ReturnType<typeof runFailClosedKillSwitch>>;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kovo-live-"));

beforeAll(async () => {
  demo = await startDemoServer(); bsc = await startMockBsc(); echo = await startEcho();
  harness = new LocalMixnetHarness({ latencyMs: [0, 0] }); await harness.start();
  urls = { alphaUrl: `${demo.baseUrl}/api/v1/alpha`, bep322Url: `${demo.baseUrl}/api/v1/bep322`, rpcUrl: bsc.mainnetUrl, testnetRpcUrl: bsc.testnetUrl, ipEchoUrl: echo.url };
  const r = await resolveTransport({ selection: "harness", socks5Url: "", requireLiveNym: false, ipEchoUrl: echo.url, harness });
  base = [];
  for (let i = 0; i < 2; i++) {
    base.push(await runComparison({ identity, direct: new KovoTransport({ mode: "direct", status: {} as TransportStatus }), kovo: new KovoTransport({ mode: "kovo", status: r.status, ledger: new EgressLedger() }), urls }));
  }
  kill = await runFailClosedKillSwitch(killSwitchFlows(urls));
});
afterAll(async () => {
  await harness.stop(); await demo.close(); await bsc.close(); await echo.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** Gives a harness run the addresses a live run sees. */
function liveRun(run: FlowRun, side: "direct" | "kovo", sample: number, sellerSaw: string): FlowRun {
  const c = structuredClone(run);
  for (const f of ["paid-data", "rpc", "swap"] as const) {
    c.outcomes[f].egressIp = side === "direct" ? HOME4 : EXIT4;
    c.outcomes[f].egressIpV6 = side === "direct" ? (sample === 0 ? HOME6a : HOME6b) : EXIT6;
  }
  c.outcomes["paid-data"].data!.sellerObserved!.callerIp = sellerSaw;
  c.outcomes.swap.data!.submission.observed!.callerIp = sellerSaw;
  return c;
}

function liveInput(kovoSellerSaw: string[]): ProofInput {
  const comparisons = base.map((cmp, i) => ({
    ...cmp,
    direct: liveRun(cmp.direct, "direct", i, i === 0 ? HOME6a : HOME6b),
    kovo: liveRun(cmp.kovo, "kovo", i, kovoSellerSaw[i]!),
  }));
  return {
    comparisons,
    killSwitch: kill,
    kovoStatus: { selection: "nym", state: "live-nym", label: "Live Nym Mixnet", usable: true, socks5Url: "socks5h://127.0.0.1:1080", remoteDns: true, directIp: HOME4, exitIp: EXIT4, ipsDiffer: true, claimsNymExit: true, detail: `Live Nym Mixnet: services see ${EXIT4} instead of ${HOME4}.`, checkedAt: "" },
    kovoLedgerRecords: [], localDnsQueries: 0, directEgressAttempts: 0, harnessConnects: null,
    directIpBaseline: HOME4,
    urls: { ...urls, alphaUrl: "https://t.example/api/v1/alpha", bep322Url: "https://t.example/api/v1/bep322" },
    samplesRequested: 2,
    mockChainData: false,
  };
}

describe("addresses in live runs", () => {
  it("normalizes addresses so one IPv6 address written two ways compares equal", () => {
    expect(normalizeIp("2001:41D0:AB04:0:0:4:0:79")).toBe(EXIT6);
    expect(normalizeIp("::ffff:141.227.135.132")).toBe(EXIT4);
    expect(normalizeIp(" 141.227.135.132 ")).toBe(EXIT4);
  });

  it("verifies the seller's IPv6 address against the IPv6 exit measured through Kovo, and masks every own address", () => {
    const report = buildProofReport(liveInput([EXIT6, EXIT4]));
    const p2 = report.part2_sourceIp;
    expect(p2.exitIpsV4).toEqual([EXIT4]);
    expect(p2.exitIpsV6).toEqual([EXIT6]);
    expect(new Set(p2.directIps)).toEqual(new Set([HOME4, HOME6a, HOME6b]));
    expect(p2.kovoAddressesSeen.every((a) => a.verifiedExit)).toBe(true);
    expect(p2.ipIsolationClaimed).toBe(true);
    expect(report.summary.find((c) => c.name.startsWith("Every address the services saw"))!.pass).toBe(true);

    const own = p2.directIps.filter((ip) => !p2.exitIps.includes(ip));
    const prepared = prepareProofReport(report, { reportsDir: tmp, redactIps: own });
    expect(prepared.unexpectedIps).toEqual([]);
    for (const text of [prepared.markdown, prepared.json]) {
      for (const ip of [HOME4, HOME6a, HOME6b, "2a02:c7c"]) expect(text).not.toContain(ip);
      expect(text).toContain(EXIT4);
      expect(text).toContain(EXIT6);
      expect(text).toContain(MASKED_IP);
    }
    expect(JSON.parse(prepared.json).part2_sourceIp.differ).toBe(true);
  });

  it("rejects an address the services saw that was not measured through Kovo", () => {
    const other = "2001:db8:dead::1";
    const report = buildProofReport(liveInput([EXIT4, other]));
    expect(report.part2_sourceIp.kovoAddressesSeen.filter((a) => !a.verifiedExit).map((a) => a.ip)).toEqual([other, other]);
    expect(report.part2_sourceIp.ipIsolationClaimed).toBe(false);
    expect(report.summary.find((c) => c.name.startsWith("Every address the services saw"))!.pass).toBe(false);
    // IP isolation is not proven, so it cannot even be saved as a live Nym report.
    expect(() => prepareProofReport(report, { reportsDir: tmp, redactIps: [HOME4, HOME6a, HOME6b] })).toThrow(/not every flow/);
  });

  it("flags a service that saw one of the operator's own addresses", () => {
    const report = buildProofReport(liveInput([EXIT4, HOME6b]));
    expect(report.summary.find((c) => c.name.startsWith("Every address the services saw"))!.detail).toMatch(/2 matched the operator.s own addresses/);
    expect(report.part2_sourceIp.ipIsolationClaimed).toBe(false);
  });

  it("completion checks cover every sample, not only the first", () => {
    const input = liveInput([EXIT4, EXIT4]);
    input.comparisons[1]!.direct.outcomes.rpc.ok = false;
    input.comparisons[1]!.direct.outcomes.rpc.error = "getaddrinfo ENOTFOUND data-seed-prebsc-1-s1.bnbchain.org";
    input.directDnsRetries = 2;
    const report = buildProofReport(input);
    const c = report.summary.find((x) => x.name === "Three flows completed Without Kovo")!;
    expect(c.pass).toBe(false);
    expect(c.detail).toMatch(/^1\/2 runs completed all three flows; run 2 rpc: getaddrinfo ENOTFOUND/);
    expect(c.detail).toMatch(/2 DNS retries in the direct comparison/);
    expect(report.part1_outboundFlows.coverage.directDnsRetries).toBe(2);
    expect(report.summary.find((x) => x.name === "Three flows completed With Kovo")!.detail).toBe("2/2 runs completed all three flows");
  });

  it("checks every sample's payment details and spending wallet", () => {
    const input = liveInput([EXIT4, EXIT4]);
    input.comparisons[1]!.kovo.outcomes["paid-data"].data!.sellerObserved!.reason = "pre-trade-signal";
    const report = buildProofReport(input);
    const m = report.part3_bypassPrevention.metadataLeakCheck[0]!;
    expect(m.pass).toBe(false);
    expect(m.detail).toMatch(/^run 2: /);
  });

  it("masks addresses in printed summaries too", () => {
    const report = buildProofReport(liveInput([EXIT4, EXIT4]));
    const printed = redactIps(report.honesty, [HOME4, HOME6a, HOME6b]);
    expect(printed).not.toMatch(/102\.89|2a02:c7c/);
    expect(printed).toContain(EXIT4);
  });
});

describe("clearnet exceptions", () => {
  it("list the IPv6 echo next to the IPv4 echo when it is configured", () => {
    const input = liveInput([EXIT4, EXIT4]);
    input.urls = { ...input.urls, ipEchoUrl: "https://api.ipify.org?format=json", ipEchoV6Url: "https://api6.ipify.org?format=json" };
    const ex = buildProofReport(input).part1_outboundFlows.clearnetExceptions;
    expect(ex.find((e) => e.name === "Direct IP baseline")!.destination).toBe("api.ipify.org, api6.ipify.org");
    expect(ex.find((e) => e.name === "Without-Kovo comparison runs")!.destination).toMatch(/api\.ipify\.org, api6\.ipify\.org$/);
    delete input.urls.ipEchoV6Url;
    expect(buildProofReport(input).part1_outboundFlows.clearnetExceptions.find((e) => e.name === "Direct IP baseline")!.destination).toBe("api.ipify.org");
  });
});
