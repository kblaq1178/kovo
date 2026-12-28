import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bytesToHex } from "@noble/hashes/utils";
import { identityFromPrivateKey } from "../src/lib/kovo/crypto/identity";
import { fromHex } from "../src/lib/kovo/crypto/keys";
import { startDemoServer, type DemoServer } from "../src/lib/kovo/demo-server";
import type { FlowUrls } from "../src/lib/kovo/flows";
import { latencyStats, runProofHarness, type ProofReport } from "../src/lib/kovo/proof";
import { MASKED_IP, assertNoSecrets, containsIp, listIps, redactIps, renderProofMarkdown, reportKind, reportToJson, writeProofReport } from "../src/lib/kovo/proof-render";
import { KovoTransport, LocalMixnetHarness, resolveTransport, type TransportStatus } from "../src/lib/kovo/transport/index";
import { startEcho, startMockBsc, type MockBsc } from "./helpers/mock-bsc";

const identity = identityFromPrivateKey(fromHex(`0x${"6b".repeat(32)}`));
let demo: DemoServer;
let bsc: MockBsc;
let echo: Awaited<ReturnType<typeof startEcho>>;
let harness: LocalMixnetHarness;
let urls: FlowUrls;
let report: ProofReport;
const secrets: Uint8Array[] = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kovo-proof-"));

async function makeReport(opts: { samples?: number; privacyPools?: boolean } = {}) {
  const r = await resolveTransport({ selection: "harness", socks5Url: "", requireLiveNym: false, ipEchoUrl: urls.ipEchoUrl, harness });
  return runProofHarness({
    identity,
    direct: new KovoTransport({ mode: "direct", status: {} as TransportStatus }),
    kovo: new KovoTransport({ mode: "kovo", status: r.status, ledger: r.ledger }),
    urls,
    samples: opts.samples ?? 2,
    harnessConnects: harness.connects,
    privacyPools: opts.privacyPools,
    collectSecrets: secrets,
  });
}

beforeAll(async () => {
  demo = await startDemoServer();
  bsc = await startMockBsc();
  echo = await startEcho();
  harness = new LocalMixnetHarness({ latencyMs: [5, 15] });
  await harness.start();
  const lh = (u: string) => u.replace("127.0.0.1", "localhost");
  urls = {
    alphaUrl: lh(`${demo.baseUrl}/api/v1/alpha`),
    bep322Url: lh(`${demo.baseUrl}/api/v1/bep322`),
    rpcUrl: lh(bsc.mainnetUrl),
    testnetRpcUrl: lh(bsc.testnetUrl),
    ipEchoUrl: lh(echo.url),
  };
  report = await makeReport();
});
afterAll(async () => {
  await harness.stop();
  await demo.close();
  await bsc.close();
  await echo.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("latency statistics", () => {
  it("computes min, p50, p95 and max with nearest rank, and null when there are no samples", () => {
    expect(latencyStats([])).toBeNull();
    expect(latencyStats([30, 10, 20])).toEqual({ samples: 3, minMs: 10, p50Ms: 20, p95Ms: 30, maxMs: 30 });
    const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(latencyStats(hundred)).toMatchObject({ p50Ms: 50, p95Ms: 95, maxMs: 100 });
  });
});

describe("four-part proof report", () => {
  it("puts the four official parts first, in official order, in Markdown", () => {
    const md = renderProofMarkdown(report);
    const h2 = [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1]!);
    expect(h2.slice(0, 4)).toEqual([
      "Part 1. Outbound flows: mixnet or clearnet",
      "Part 2. Source IP with and without the mixnet",
      "Part 3. Routing bypass prevention",
      "Part 4. Latency for three flows",
    ]);
    expect(h2.indexOf("Appendix: identity and funding")).toBeGreaterThan(3);
  });

  it("puts the four official parts first, in official order, in JSON", () => {
    const keys = Object.keys(JSON.parse(reportToJson(report)));
    const parts = ["part1_outboundFlows", "part2_sourceIp", "part3_bypassPrevention", "part4_latency", "appendix_identityAndFunding"];
    const idx = parts.map((p) => keys.indexOf(p));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });

  it("is honest about the harness: labelled, no Nym exit IP claimed, IP isolation not claimed", () => {
    expect(report.transport).toMatchObject({ state: "harness", label: "Local Mixnet Proxy Harness", liveNym: false, claimsNymExit: false });
    expect(report.part2_sourceIp.ipIsolationClaimed).toBe(false);
    expect(report.honesty).toMatch(/did NOT hide the IP address/);
    const md = renderProofMarkdown(report);
    expect(md).toContain("**Not live Nym traffic.**");
    expect(md).toContain("IP isolation: not claimed for this run.");
    expect(md).not.toMatch(/Nym exit \(/);
    expect(report.summary.find((c) => c.name.startsWith("IP address hidden"))!.pass).toBeNull();
  });

  it("Part 1 lists each flow's route, destinations and echo IPs, and every clearnet exception", () => {
    const p1 = report.part1_outboundFlows;
    expect(p1.flows.map((f) => f.flow)).toEqual(["paid-data", "rpc", "swap"]);
    for (const f of p1.flows) {
      expect(f.route).toBe("Local Mixnet Proxy Harness (not Nym)");
      expect(f.destinations.length).toBeGreaterThan(0);
      expect(f.directEchoIp).toBe("127.0.0.1");
      expect(f.kovoEchoIp).toBe("127.0.0.1");
      expect(f.completed).toEqual({ direct: true, kovo: true });
    }
    expect(p1.flows.find((f) => f.flow === "swap")!.destinations.length).toBe(2); // RPC node + BEP-322 endpoint
    const names = p1.clearnetExceptions.map((e) => e.name);
    expect(names).toContain("Direct IP baseline");
    expect(names).toContain("Browser to the Kovo website's own API");
    expect(p1.clearnetExceptions.every((e) => e.expected)).toBe(true);
    expect(p1.coverage).toMatchObject({ socks5h: true, remoteDns: true, localDnsQueries: 0, directEgressAttempts: 0 });
    expect(p1.coverage.scrubbedHeaders).toContain("x-reason");
    expect(p1.dnsCheck.proxyConnects!.domain).toBeGreaterThan(0);
    expect(p1.dnsCheck.proxyConnects!.ipv4).toBe(0);
  });

  it("Part 2 shows the per-mode evidence for the handshake, RPC reads and the signed swap", () => {
    const ev = report.part2_sourceIp.evidence;
    expect(ev.paidData.direct).toMatchObject({ http402: true, scheme: "eip712", receiptVerified: true, sellerPayer: identity.address, description: "CAKE/WBNB 15m alpha snapshot for session strategy", reason: "pre-trade-signal" });
    expect(ev.paidData.kovo).toMatchObject({ http402: true, receiptVerified: true, resourceUrl: null, description: null, reason: null });
    expect(ev.paidData.kovo!.sellerPayer).not.toBe(identity.address);
    expect(ev.rpc.direct!.accountRole).toBe("identity");
    expect(ev.rpc.kovo!.accountRole).toBe("spending");
    expect(ev.rpc.kovo!.mainnet).toMatchObject({ chainId: 56, registryHasCode: true });
    expect(ev.rpc.kovo!.testnet!.chainId).toBe(97);
    expect(ev.swap.kovo).toMatchObject({ simulationOk: true, balanceOverrideUsed: true, submissionAccepted: true, dryRun: true, broadcast: false });
    expect(ev.swap.kovo!.signer).toBe(ev.paidData.kovo!.sellerPayer);
  });

  it("records whether the seller and trade endpoint trusted forwarding headers", () => {
    const ev = report.part2_sourceIp.evidence;
    expect(ev.paidData.kovo!.forwardedHeaders).toBe("not-trusted");
    expect(ev.swap.kovo!.forwardedHeaders).toBe("not-trusted");
    const md = renderProofMarkdown(report);
    expect(md).toContain("| Forwarding headers trusted by the seller | no | no |");
    expect(md).toContain("| Forwarding headers trusted by the trade endpoint | no | no |");
  });

  it("Part 3 includes the lost-connection test, DNS and metadata leak checks", () => {
    const p3 = report.part3_bypassPrevention;
    expect(p3.killSwitch.summary).toBe("3/3 refused · 0 direct fallbacks");
    expect(p3.killSwitch.passed).toBe(true);
    expect(p3.dnsLeakCheck.pass).toBe(true);
    expect(p3.directEgressCheck.pass).toBe(true);
    expect(p3.metadataLeakCheck.map((c) => c.pass)).toEqual([true, true, true, true]);
    expect(renderProofMarkdown(report)).toContain("**Result: 3/3 refused · 0 direct fallbacks** (pass)");
  });

  it("Part 4 reports min/p50/p95/max per flow and mode with the sample count and median overhead", () => {
    const p4 = report.part4_latency;
    expect(p4.transportLabel).toBe("Local Mixnet Proxy Harness");
    for (const f of p4.flows) {
      expect(f.status).toBe("measured");
      expect(f.direct!.samples).toBe(2);
      expect(f.kovo!.samples).toBe(2);
      expect(f.medianOverheadMs).toBe(f.kovo!.p50Ms - f.direct!.p50Ms);
      expect(f.kovo!.minMs).toBeLessThanOrEqual(f.kovo!.p50Ms);
      expect(f.kovo!.p95Ms).toBeLessThanOrEqual(f.kovo!.maxMs);
    }
  });

  it("marks a flow without samples as unmeasured", async () => {
    bsc.swapMode = "revert";
    try {
      const r = await makeReport({ samples: 1 });
      const swap = r.part4_latency.flows.find((f) => f.flow === "swap")!;
      expect(swap).toMatchObject({ status: "unmeasured", direct: null, kovo: null, medianOverheadMs: null });
      expect(renderProofMarkdown(r)).toMatch(/\| swap \| \*\*unmeasured\*\* \| \*\*unmeasured\*\* \| \*\*unmeasured\*\* \|/);
      expect(r.summary.find((c) => c.name === "Three flows completed With Kovo")!.pass).toBe(false);
    } finally {
      bsc.swapMode = "needs-override";
    }
  });

  it("the appendix compares identity, payer, swapper and funding; all summary checks pass", async () => {
    const rows = Object.fromEntries(report.appendix_identityAndFunding.rows.map((r) => [r.detail, r]));
    expect(rows["Identity equals payer"]).toMatchObject({ direct: "yes", kovo: "no" });
    expect(rows["Identity equals swapper"]).toMatchObject({ direct: "yes", kovo: "no" });
    expect(rows["Identifying headers the seller received"]!.kovo).toBe("none");
    expect(report.summary.filter((c) => c.pass === false)).toEqual([]);
    const withPools = await makeReport({ samples: 1, privacyPools: true });
    expect(withPools.appendix_identityAndFunding.fundingReceipt).toMatchObject({ simulated: true, depositTxHash: null });
    expect(renderProofMarkdown(withPools)).toContain("Privacy Pools funding (Simulated)");
  });
});

describe("writing reports", () => {
  it("writes harness reports to reports/harness as Markdown and JSON, with no private keys", () => {
    const w = writeProofReport(report, { reportsDir: path.join(tmp, "reports"), secrets });
    expect(w.kind).toBe("harness");
    expect(path.dirname(w.markdownPath)).toBe(path.join(tmp, "reports", "harness"));
    const md = fs.readFileSync(w.markdownPath, "utf8");
    const json = fs.readFileSync(w.jsonPath, "utf8");
    expect(JSON.parse(json).kind).toBe("kovo-proof-report");
    expect(secrets.length).toBeGreaterThanOrEqual(3); // identity + one direct + one kovo session per sample
    for (const s of secrets) {
      expect(md.toLowerCase()).not.toContain(bytesToHex(s));
      expect(json.toLowerCase()).not.toContain(bytesToHex(s));
    }
  });

  it("refuses to write if a private key would appear", () => {
    const leaky = { ...report, honesty: `oops ${bytesToHex(identity.privateKey).toUpperCase()}` };
    expect(() => writeProofReport(leaky, { reportsDir: path.join(tmp, "r2"), secrets: [identity.privateKey] })).toThrow(/private key/);
    expect(() => assertNoSecrets("nothing here", [identity.privateKey])).not.toThrow();
  });

  it("keeps live Nym and harness reports apart", () => {
    expect(() => writeProofReport(report, { outDir: path.join(tmp, "reports", "live-nym"), secrets })).toThrow(/harness report into a live-nym folder/);
    const live: ProofReport = {
      ...report,
      chainData: { ...report.chainData, source: "live", mockData: false },
      transport: { ...report.transport, state: "live-nym", liveNym: true, claimsNymExit: true },
      part2_sourceIp: { ...report.part2_sourceIp, ipIsolationClaimed: true },
      run: { ...report.run, destinations: { ...report.run.destinations, alphaUrl: "https://kovo.example/api/v1/alpha", bep322Url: "https://kovo.example/api/v1/bep322" } },
    };
    expect(reportKind(live)).toBe("live-nym");
    const w = writeProofReport(live, { reportsDir: path.join(tmp, "reports"), secrets });
    expect(path.dirname(w.jsonPath)).toBe(path.join(tmp, "reports", "live-nym"));
    expect(() => writeProofReport(live, { outDir: path.join(tmp, "x", "harness") })).toThrow(/live Nym report into a harness folder/);
  });

  it("refuses a live Nym report with loopback destinations, or without proven IP isolation", () => {
    const base: ProofReport = { ...report, chainData: { ...report.chainData, source: "live", mockData: false }, transport: { ...report.transport, state: "live-nym", liveNym: true, claimsNymExit: true }, part2_sourceIp: { ...report.part2_sourceIp, ipIsolationClaimed: true } };
    expect(() => reportKind(base)).toThrow(/loopback/);
    const unproven: ProofReport = { ...base, part2_sourceIp: { ...base.part2_sourceIp, ipIsolationClaimed: false }, run: { ...base.run, destinations: { ...base.run.destinations, alphaUrl: "https://kovo.example/a", bep322Url: "https://kovo.example/b" } } };
    expect(() => reportKind(unproven)).toThrow(/not every flow/);
  });

  it("labels mock chain data in Markdown and JSON, and never saves it as a live Nym report", () => {
    expect(report.chainData).toMatchObject({ source: "mock", mockData: true });
    const md = renderProofMarkdown(report);
    expect(md).toContain("**Chain data:** **MOCK** (not BNB Chain)");
    expect(md).toContain("> **Mock chain data.**");
    expect(JSON.parse(reportToJson(report)).chainData).toMatchObject({ source: "mock", mockData: true });
    expect(JSON.parse(reportToJson(report)).chainData.detail).toMatch(/^MOCK CHAIN DATA/);
    const liveButMock: ProofReport = {
      ...report,
      transport: { ...report.transport, state: "live-nym", liveNym: true, claimsNymExit: true },
      part2_sourceIp: { ...report.part2_sourceIp, ipIsolationClaimed: true },
      run: { ...report.run, destinations: { ...report.run.destinations, alphaUrl: "https://kovo.example/a", bep322Url: "https://kovo.example/b" } },
    };
    expect(() => reportKind(liveButMock)).toThrow(/mock chain data/);
    const unknownSource = { ...liveButMock, chainData: undefined } as unknown as ProofReport;
    expect(() => reportKind(unknownSource)).toThrow(/mock chain data/);
    // A harness report may carry mock data, labelled.
    expect(reportKind(report)).toBe("harness");
  });

  it("fully masks the operator's own IP everywhere, keeping the Nym exit IP and the comparison result", () => {
    // Whole-token matching: a masked 1.2.3.4 must not touch 21.2.3.45 or 1.2.3.45.
    expect(redactIps("a 1.2.3.4 b 21.2.3.45 c 1.2.3.45 d (1.2.3.4)", ["1.2.3.4"])).toBe(`a ${MASKED_IP} b 21.2.3.45 c 1.2.3.45 d (${MASKED_IP})`);
    expect(redactIps("v6 2001:db8::5 and 2001:db8::55", ["2001:db8::5"])).toBe(`v6 ${MASKED_IP} and 2001:db8::55`);
    expect(containsIp("x 102.89.34.17,", ["102.89.34.17"])).toBe(true);
    // End of a sentence, and in JSON quotes: still found and masked.
    expect(redactIps("seen 102.89.34.17. Then \"102.89.34.17\"", ["102.89.34.17"])).toBe(`seen ${MASKED_IP}. Then "${MASKED_IP}"`);
    expect(redactIps("102.89.34.170 and 9.102.89.34.17", ["102.89.34.17"])).toBe("102.89.34.170 and 9.102.89.34.17");
    expect(listIps("from 198.51.100.73 and 127.0.0.1 and 2001:db8:1::7")).toEqual(["198.51.100.73", "127.0.0.1", "2001:db8:1::7"]);
    expect(listIps("generated 2026-12-27T20:14:31.361Z, block 0x2e1a3b0")).toEqual([]);
    expect(listIps("services see 198.51.100.73 instead of 102.89.34.17.")).toEqual(["198.51.100.73", "102.89.34.17"]);
    expect(listIps("full 2001:0db8:0000:0000:0000:ff00:0042:8329.")).toEqual(["2001:0db8:0000:0000:0000:ff00:0042:8329"]);

    const home = "102.89.34.17", homeV6 = "2001:db8:aa::17", exit = "198.51.100.73";
    const live: ProofReport = {
      ...report,
      chainData: { ...report.chainData, source: "live", mockData: false },
      transport: { ...report.transport, state: "live-nym", liveNym: true, claimsNymExit: true, detail: `Live Nym Mixnet: services see ${exit} instead of ${home}.` },
      part1_outboundFlows: { ...report.part1_outboundFlows, flows: report.part1_outboundFlows.flows.map((f) => ({ ...f, directEchoIp: home, kovoEchoIp: exit })) },
      part2_sourceIp: {
        ...report.part2_sourceIp, ipIsolationClaimed: true, directIp: home, exitIps: [exit], differ: true,
        evidence: { ...report.part2_sourceIp.evidence, paidData: { direct: { ...report.part2_sourceIp.evidence.paidData.direct!, sellerCallerIp: homeV6 }, kovo: { ...report.part2_sourceIp.evidence.paidData.kovo!, sellerCallerIp: exit } } },
      },
      whatChanged: [...report.whatChanged, { detail: "IP address the seller saw", withoutKovo: homeV6, withKovo: exit, changed: true }],
      run: { ...report.run, destinations: { ...report.run.destinations, alphaUrl: "https://t.example/api/v1/alpha", bep322Url: "https://t.example/api/v1/bep322" } },
    };
    const w = writeProofReport(live, { reportsDir: path.join(tmp, "redact"), secrets, redactIps: [home, homeV6] });
    const md = fs.readFileSync(w.markdownPath, "utf8");
    const raw = fs.readFileSync(w.jsonPath, "utf8");
    const json = JSON.parse(raw);
    for (const text of [md, raw]) {
      expect(text).not.toContain(home);
      expect(text).not.toContain(homeV6);
      expect(text).not.toContain("102.89");
      expect(text).toContain(exit);
    }
    expect(md).toContain(`| ${MASKED_IP} | ${exit} | yes |`);
    expect(json.part2_sourceIp).toMatchObject({ directIp: MASKED_IP, exitIps: [exit], differ: true, ipIsolationClaimed: true });
    expect(json.part2_sourceIp.evidence.paidData.direct.sellerCallerIp).toBe(MASKED_IP);
    expect(json.part2_sourceIp.evidence.paidData.kovo.sellerCallerIp).toBe(exit);
    expect(listIps(md + raw).filter((ip) => ip !== exit && !ip.startsWith("127."))).toEqual([]);
  });

  it("refuses to write when Kovo stopped every request", () => {
    const stopped: ProofReport = { ...report, transport: { ...report.transport, state: "unreachable", label: "SOCKS5 unreachable: requests stopped" } };
    expect(() => reportKind(stopped)).toThrow(/stopped every request/);
  });
});
