/**
 * The proof report, in the Nym track's four-part format, in official order:
 *   1. Outbound flows: mixnet or clearnet (with every clearnet exception)
 *   2. Source IP with and without the mixnet
 *   3. Routing bypass prevention
 *   4. Latency for three flows
 * Appendix: identity and funding. Then limits.
 * Every value comes from what the run measured. The report never contains private keys.
 */
import type { IdentityWallet } from "./crypto/identity";
import { killSwitchFlows, runComparison, type ComparisonRow, type FlowRun, type FlowUrls } from "./flows";
import { SCRUBBED_HEADERS } from "./scrub";
import { prepareCompliantFunding, type SimulatedFundingReceipt } from "../../privacy/privacy-pools";
import {
  runFailClosedKillSwitch,
  type EgressRecord,
  type FlowName,
  type HarnessConnect,
  type KillSwitchResult,
  type KovoTransport,
  type TransportStatus,
} from "./transport/index";

export const FLOW_NAMES: FlowName[] = ["paid-data", "rpc", "swap"];
export const FLOW_TASKS: Record<FlowName, string> = {
  "paid-data": "Buying market data (x402/B402)",
  rpc: "Checking BNB Chain (JSON-RPC)",
  swap: "Preparing a trade (PancakeSwap V2 + BEP-322)",
};

export interface LatencyStats {
  samples: number;
  minMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

/** Nearest-rank percentiles. Returns null for no samples ("unmeasured"). */
export function latencyStats(samples: number[]): LatencyStats | null {
  if (samples.length === 0) return null;
  const s = [...samples].sort((a, b) => a - b);
  const rank = (p: number) => s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
  return { samples: s.length, minMs: s[0]!, p50Ms: rank(50), p95Ms: rank(95), maxMs: s[s.length - 1]! };
}

export interface ClearnetException {
  name: string;
  destination: string;
  reason: string;
  expected: boolean;
}

export interface Check {
  name: string;
  pass: boolean | null; // null = not claimed / not applicable
  detail: string;
}

export interface ProofReport {
  kind: "kovo-proof-report";
  version: 1;
  generatedAt: string;
  transport: {
    state: TransportStatus["state"];
    label: string;
    liveNym: boolean;
    claimsNymExit: boolean;
    socks5Url: string;
    detail: string;
  };
  /** Where the chain data came from. "mock" reports can never be saved as live Nym reports. */
  chainData: { source: "live" | "mock"; mockData: boolean; rpcHosts: string[]; detail: string };
  honesty: string;
  summary: Check[];
  part1_outboundFlows: {
    flows: {
      flow: FlowName;
      task: string;
      route: string;
      destinations: string[];
      directEchoIp: string | null;
      kovoEchoIp: string | null;
      completed: { direct: boolean; kovo: boolean };
    }[];
    clearnetExceptions: ClearnetException[];
    coverage: {
      transport: string;
      socks5h: boolean;
      remoteDns: boolean;
      requestsThroughProxy: number;
      localDnsQueries: number;
      directEgressAttempts: number;
      scrubbedHeaders: string[];
    };
    dnsCheck: {
      localDnsQueries: number;
      proxyConnects: { domain: number; ipv4: number; ipv6: number } | null;
      verdict: string;
    };
  };
  part2_sourceIp: {
    directIp: string | null;
    exitIps: string[];
    differ: boolean | null;
    ipIsolationClaimed: boolean;
    transportLabel: string;
    honesty: string;
    evidence: {
      paidData: Record<"direct" | "kovo", {
        http402: boolean;
        scheme: string | null;
        receiptVerified: boolean;
        sellerPayer: string | null;
        sellerCallerIp: string | null;
        resourceUrl: string | null;
        description: string | null;
        reason: string | null;
        settlement: string;
        /** "trusted" only when the seller was configured to run behind a tunnel or host. */
        forwardedHeaders: "trusted" | "not-trusted" | null;
      } | null>;
      rpc: Record<"direct" | "kovo", {
        accountRole: string;
        account: string;
        mainnet: { chainId: number; blockNumber: number; registryHasCode: boolean } | null;
        testnet: { chainId: number; blockNumber: number } | null;
        quoteAmountOut: string | null;
      } | null>;
      swap: Record<"direct" | "kovo", {
        signer: string | null;
        simulationOk: boolean;
        balanceOverrideUsed: boolean;
        gasSource: string;
        submissionAccepted: boolean;
        dryRun: boolean;
        broadcast: false;
        note: string;
        forwardedHeaders: "trusted" | "not-trusted" | null;
      } | null>;
    };
  };
  part3_bypassPrevention: {
    killSwitch: KillSwitchResult;
    dnsLeakCheck: Check;
    metadataLeakCheck: Check[];
    directEgressCheck: Check;
  };
  part4_latency: {
    transportLabel: string;
    samplesRequested: number;
    flows: {
      flow: FlowName;
      status: "measured" | "unmeasured";
      direct: LatencyStats | null;
      kovo: LatencyStats | null;
      medianOverheadMs: number | null;
    }[];
  };
  appendix_identityAndFunding: {
    rows: { detail: string; direct: string; kovo: string }[];
    fundingReceipt: SimulatedFundingReceipt | null;
  };
  whatChanged: ComparisonRow[];
  limits: string[];
  run: { samples: number; destinations: FlowUrls; directRunAt: string; kovoRunAt: string };
}

export interface ProofInput {
  comparisons: { direct: FlowRun; kovo: FlowRun; changes: ComparisonRow[] }[];
  killSwitch: KillSwitchResult;
  kovoStatus: TransportStatus;
  kovoLedgerRecords: EgressRecord[];
  localDnsQueries: number;
  directEgressAttempts: number;
  harnessConnects: HarnessConnect[] | null;
  directIpBaseline: string | null;
  urls: FlowUrls;
  samplesRequested: number;
  fundingReceipt?: SimulatedFundingReceipt | null;
  /** True if the run used mock chain data (declared, or detected from x-kovo-mock-chain responses). */
  mockChainData?: boolean;
}

const hostOf = (u: string) => new URL(u).host;
const v = (x: string | null | undefined) => x ?? "not sent";

export const LIMITS = [
  "Transactions on BNB Chain remain public, including trade amounts.",
  "Sending funds straight from the public identity wallet to the spending wallet can link the two.",
  "Nym adds latency (seconds), so Kovo is not for high-frequency trading.",
  "Kovo cannot protect against a compromised operator machine.",
  "Payments are signed but not settled: no tokens move.",
  "Trades are a signed dry run, not broadcast.",
  "Privacy Pools funding, when shown, is simulated.",
  "The ERC-8004 identity is not registered on-chain in this demo; registration is optional and needs gas.",
  "Even with the IP hidden, an RPC provider can try to link requests by timing; Kovo keeps identity reads out of spending runs to reduce this.",
];

export function buildProofReport(input: ProofInput): ProofReport {
  const first = input.comparisons[0];
  if (!first) throw new Error("no comparison runs");
  const { direct, kovo } = first;
  const st = input.kovoStatus;
  const liveNym = st.state === "live-nym";
  const routeLabel = liveNym ? "mixnet (Live Nym Mixnet)" : st.state === "harness" ? "Local Mixnet Proxy Harness (not Nym)" : `stopped (${st.label})`;

  // Part 1
  const destsByFlow = (flow: FlowName) =>
    [...new Set(input.kovoLedgerRecords.filter((r) => r.flow === flow && r.purpose !== "egress IP check").map((r) => r.destinationHost))];
  const flows = FLOW_NAMES.map((flow) => ({
    flow,
    task: FLOW_TASKS[flow],
    route: routeLabel,
    destinations: destsByFlow(flow),
    directEchoIp: direct.outcomes[flow].egressIp,
    kovoEchoIp: kovo.outcomes[flow].egressIp,
    completed: { direct: direct.outcomes[flow].ok, kovo: kovo.outcomes[flow].ok },
  }));

  const unexpected = input.kovoLedgerRecords.filter((r) => r.route === "clearnet" && !r.exception);
  const clearnetExceptions: ClearnetException[] = [
    { name: "Direct IP baseline", destination: hostOf(input.urls.ipEchoUrl), reason: "Measures the operator's real IP for the comparison in Part 2. Carries no agent traffic.", expected: true },
    { name: "Browser to the Kovo website's own API", destination: "the website's own origin", reason: "The page talks to its own server, which then runs the flows. Not agent traffic.", expected: true },
    { name: "Without-Kovo comparison runs", destination: [...new Set([hostOf(input.urls.alphaUrl), hostOf(input.urls.rpcUrl), hostOf(input.urls.testnetRpcUrl), hostOf(input.urls.bep322Url), hostOf(input.urls.ipEchoUrl)])].join(", "), reason: "Deliberately sent directly to show what leaks without Kovo.", expected: true },
    { name: "Nym provider lookup (setup only)", destination: "mainnet-node-status-api.nymtech.cc", reason: "The start-nym scripts query Harbourmaster before the Nym client starts. Not agent traffic; not made by Kovo while running.", expected: true },
    ...unexpected.map((r) => ({ name: `UNEXPECTED clearnet request (${r.flow ?? "no flow"}: ${r.purpose})`, destination: r.destinationHost, reason: "A Kovo-mode request left without the proxy. This is a failure.", expected: false })),
  ];

  const proxied = input.kovoLedgerRecords.filter((r) => r.route !== "clearnet").length;
  const connects = input.harnessConnects
    ? {
        domain: input.harnessConnects.filter((c) => c.addressType === "domain").length,
        ipv4: input.harnessConnects.filter((c) => c.addressType === "ipv4").length,
        ipv6: input.harnessConnects.filter((c) => c.addressType === "ipv6").length,
      }
    : null;
  const dnsVerdict =
    input.localDnsQueries === 0
      ? `Kovo made 0 local DNS lookups for destinations; hostnames were sent to the proxy (socks5h).${connects ? ` Proxy CONNECT log: ${connects.domain} by hostname, ${connects.ipv4 + connects.ipv6} by IP literal (no DNS needed).` : ""}`
      : `FAIL: ${input.localDnsQueries} local DNS lookups were attempted (and refused).`;

  // Part 2
  const exitIps = [...new Set(FLOW_NAMES.map((f) => kovo.outcomes[f].egressIp).filter((x): x is string => !!x))];
  const directIp = input.directIpBaseline ?? st.directIp ?? direct.outcomes["paid-data"].egressIp;
  const allKovoDone = FLOW_NAMES.every((f) => kovo.outcomes[f].ok);
  const differ = directIp && exitIps.length ? exitIps.every((ip) => ip !== directIp) : null;
  // Claimed only for proven live Nym, with every flow's exit IP measured and different from the direct IP.
  const ipIsolationClaimed =
    liveNym && st.claimsNymExit && differ === true && FLOW_NAMES.every((f) => !!kovo.outcomes[f].egressIp && kovo.outcomes[f].egressIp !== directIp);
  const honesty = ipIsolationClaimed
    ? `Live Nym Mixnet: every flow left through a Nym exit (${exitIps.join(", ")}); the services did not see the operator's IP (${directIp}).`
    : st.state === "harness"
      ? "Local Mixnet Proxy Harness: this run did NOT hide the IP address. The harness is a local test hop, not Nym, so the exit IP equals the direct IP. No Nym exit IP is claimed. The wallet and payment protections shown here are real."
      : liveNym
        ? "Live Nym was detected, but not every flow's exit IP was measured as different from the direct IP, so IP isolation is not claimed for this run."
        : `Kovo stopped every request (${st.label}). Nothing was sent, so no IP result is claimed.`;

  const paidEv = (run: FlowRun) => {
    const d = run.outcomes["paid-data"].data;
    if (!d) return null;
    return {
      http402: d.http402,
      scheme: d.scheme,
      receiptVerified: d.receiptVerified,
      sellerPayer: d.sellerObserved?.payer ?? null,
      sellerCallerIp: d.sellerObserved?.callerIp ?? null,
      resourceUrl: d.sellerObserved?.resourceUrl ?? null,
      description: d.sellerObserved?.description ?? null,
      reason: d.sellerObserved?.reason ?? null,
      settlement: "signed authorization (not settled)",
      forwardedHeaders: d.sellerObserved?.forwardedHeaders ?? null,
    };
  };
  const rpcEv = (run: FlowRun) => {
    const d = run.outcomes.rpc.data;
    if (!d) return null;
    return {
      accountRole: d.mainnet.account.role,
      account: d.mainnet.account.address,
      mainnet: { chainId: d.mainnet.chainId, blockNumber: d.mainnet.blockNumber, registryHasCode: d.mainnet.erc8004Registry.hasCode },
      testnet: { chainId: d.testnet.chainId, blockNumber: d.testnet.blockNumber },
      quoteAmountOut: d.quote.amountOut,
    };
  };
  const swapEv = (run: FlowRun) => {
    const d = run.outcomes.swap.data;
    if (!d) return null;
    return {
      signer: d.signedTx.recoveredSigner,
      simulationOk: d.simulation.ok,
      balanceOverrideUsed: d.simulation.balanceOverrideUsed,
      gasSource: d.simulation.gasSource,
      submissionAccepted: d.submission.accepted,
      dryRun: d.submission.result?.dryRun === true,
      broadcast: false as const,
      note: "Signed dry run, not broadcast.",
      forwardedHeaders: d.submission.observed?.forwardedHeaders ?? null,
    };
  };

  // Part 3
  const kPaid = kovo.outcomes["paid-data"].data;
  const seen = kPaid?.sellerObserved ?? null;
  const subSeen = kovo.outcomes.swap.data?.submission.observed ?? null;
  const metadataLeakCheck: Check[] = [
    { name: "Seller received no resource_url, description, or reason", pass: seen ? !seen.resourceUrl && !seen.description && !seen.reason : null, detail: seen ? `resource_url: ${v(seen.resourceUrl)}; description: ${v(seen.description)}; reason: ${v(seen.reason)}` : "paid-data flow did not complete" },
    { name: "Seller received no identifying headers", pass: seen ? Object.keys(seen.identifyingHeaders).length === 0 : null, detail: seen ? Object.keys(seen.identifyingHeaders).join(", ") || "none" : "paid-data flow did not complete" },
    { name: "Payment authorization carried only scheme, payer, signature, nonce, expiry, mac", pass: seen ? seen.authorizationFields.join(",") === "scheme,payer,signature,nonce,expiry,mac" && !seen.embeddedChallenge : null, detail: seen ? seen.authorizationFields.join(", ") : "paid-data flow did not complete" },
    { name: "Trade submission endpoint received no identifying headers", pass: subSeen ? Object.keys(subSeen.identifyingHeaders).length === 0 : null, detail: subSeen ? Object.keys(subSeen.identifyingHeaders).join(", ") || "none" : "not reported by this endpoint" },
  ];
  const dnsLeakCheck: Check = { name: "No local DNS lookups in Kovo mode", pass: input.localDnsQueries === 0, detail: dnsVerdict };
  const directEgressCheck: Check = {
    name: "No direct (unproxied) requests in Kovo mode",
    pass: input.directEgressAttempts === 0 && unexpected.length === 0,
    detail: `${input.directEgressAttempts} direct attempts blocked; ${unexpected.length} unexpected clearnet requests`,
  };

  // Part 4
  const durations = (mode: "direct" | "kovo", flow: FlowName) =>
    input.comparisons.map((c) => c[mode].outcomes[flow]).filter((o) => o.ok).map((o) => o.durationMs);
  const latency = FLOW_NAMES.map((flow) => {
    const d = latencyStats(durations("direct", flow));
    const k = latencyStats(durations("kovo", flow));
    return { flow, status: d && k ? ("measured" as const) : ("unmeasured" as const), direct: d, kovo: k, medianOverheadMs: d && k ? k.p50Ms - d.p50Ms : null };
  });

  // Appendix
  const dSwapSigner = direct.outcomes.swap.data?.signedTx.recoveredSigner ?? null;
  const kSwapSigner = kovo.outcomes.swap.data?.signedTx.recoveredSigner ?? null;
  const dPayer = direct.outcomes["paid-data"].data?.receipt?.payer ?? null;
  const kPayer = kPaid?.receipt?.payer ?? null;
  const identityAddr = direct.session.identityAddress;
  const yn = (b: boolean | null) => (b === null ? "unknown" : b ? "yes" : "no");
  const eq = (a: string | null) => (a ? a.toLowerCase() === identityAddr.toLowerCase() : null);
  const headersSeen = (run: FlowRun) => {
    const o = run.outcomes["paid-data"].data?.sellerObserved;
    return o ? Object.keys(o.identifyingHeaders).join(", ") || "none" : "unknown";
  };
  const funding = input.fundingReceipt ?? null;
  const rows = [
    { detail: "ERC-8004 identity", direct: identityAddr, kovo: kovo.session.identityAddress },
    { detail: "x402 payer", direct: v(dPayer), kovo: v(kPayer) },
    { detail: "BSC swapper (trade signer)", direct: v(dSwapSigner), kovo: v(kSwapSigner) },
    { detail: "Identity equals payer", direct: yn(eq(dPayer)), kovo: yn(eq(kPayer)) },
    { detail: "Identity equals swapper", direct: yn(eq(dSwapSigner)), kovo: yn(eq(kSwapSigner)) },
    { detail: "Identifying headers the seller received", direct: headersSeen(direct), kovo: headersSeen(kovo) },
    { detail: "Spending wallet source", direct: "the public identity wallet", kovo: `fresh ERC-5564 stealth address (view tag ${kovo.session.announcement?.viewTag ?? "?"}, key recovery verified: ${yn(kovo.session.verification?.recoveredKeyMatches ?? null)})` },
    { detail: "Funding source", direct: "not funded (dry run)", kovo: funding ? "0xbow Privacy Pools v2 (Simulated)" : "not funded (dry run)" },
    { detail: "Funding unlinkability", direct: "n/a: the identity pays directly", kovo: funding ? `Simulated only: inclusion proof ${funding.inclusionProof.verified ? "verifies" : "fails"}; no deposit made` : "not shown; funding the spending wallet straight from the identity would link them" },
  ];

  const summary: Check[] = [
    { name: "Three flows completed With Kovo", pass: allKovoDone, detail: FLOW_NAMES.map((f) => `${f}: ${kovo.outcomes[f].ok ? "ok" : kovo.outcomes[f].error ?? "failed"}`).join("; ") },
    { name: "Three flows completed Without Kovo", pass: FLOW_NAMES.every((f) => direct.outcomes[f].ok), detail: FLOW_NAMES.map((f) => `${f}: ${direct.outcomes[f].ok ? "ok" : direct.outcomes[f].error ?? "failed"}`).join("; ") },
    { name: "Spending wallet differs from the public identity", pass: kovo.walletUsed !== identityAddr && kPayer !== null && !eq(kPayer) && kSwapSigner !== null && !eq(kSwapSigner), detail: `identity ${identityAddr}; Kovo wallet ${kovo.walletUsed}` },
    { name: "Payment details removed", pass: metadataLeakCheck.every((c) => c.pass !== false) && metadataLeakCheck.slice(0, 3).every((c) => c.pass === true), detail: "see Part 3" },
    { name: "Lost-connection test", pass: input.killSwitch.passed, detail: input.killSwitch.summary },
    { name: "No direct requests or local DNS lookups in Kovo mode", pass: directEgressCheck.pass && dnsLeakCheck.pass, detail: `${directEgressCheck.detail}; ${input.localDnsQueries} local DNS lookups` },
    { name: "IP address hidden (Live Nym only)", pass: ipIsolationClaimed ? true : null, detail: ipIsolationClaimed ? `exit ${exitIps.join(", ")} vs direct ${directIp}` : "not claimed for this run" },
  ];

  const mock = input.mockChainData === true;
  const rpcHosts = [...new Set([hostOf(input.urls.rpcUrl), hostOf(input.urls.testnetRpcUrl)])];
  return {
    kind: "kovo-proof-report",
    version: 1,
    generatedAt: new Date().toISOString(),
    transport: { state: st.state, label: st.label, liveNym, claimsNymExit: st.claimsNymExit, socks5Url: st.socks5Url, detail: st.detail },
    chainData: {
      source: mock ? "mock" : "live",
      mockData: mock,
      rpcHosts,
      detail: mock
        ? `MOCK CHAIN DATA: the BSC JSON-RPC answers came from a local mock node (${rpcHosts.join(", ")}), not BNB Chain. Block numbers, balances, quotes and simulations are not real.`
        : `BSC JSON-RPC answers came from ${rpcHosts.join(", ")}.`,
    },
    honesty,
    summary,
    part1_outboundFlows: {
      flows,
      clearnetExceptions,
      coverage: {
        transport: st.label,
        socks5h: st.socks5Url.startsWith("socks5h://"),
        remoteDns: st.remoteDns,
        requestsThroughProxy: proxied,
        localDnsQueries: input.localDnsQueries,
        directEgressAttempts: input.directEgressAttempts,
        scrubbedHeaders: [...SCRUBBED_HEADERS],
      },
      dnsCheck: { localDnsQueries: input.localDnsQueries, proxyConnects: connects, verdict: dnsVerdict },
    },
    part2_sourceIp: {
      directIp,
      exitIps,
      differ,
      ipIsolationClaimed,
      transportLabel: st.label,
      honesty,
      evidence: {
        paidData: { direct: paidEv(direct), kovo: paidEv(kovo) },
        rpc: { direct: rpcEv(direct), kovo: rpcEv(kovo) },
        swap: { direct: swapEv(direct), kovo: swapEv(kovo) },
      },
    },
    part3_bypassPrevention: { killSwitch: input.killSwitch, dnsLeakCheck, metadataLeakCheck, directEgressCheck },
    part4_latency: { transportLabel: st.label, samplesRequested: input.samplesRequested, flows: latency },
    appendix_identityAndFunding: { rows, fundingReceipt: funding },
    whatChanged: first.changes,
    limits: LIMITS,
    run: { samples: input.comparisons.length, destinations: input.urls, directRunAt: direct.ranAt, kovoRunAt: kovo.ranAt },
  };
}

export interface RunProofOptions {
  identity: IdentityWallet;
  direct: KovoTransport;
  kovo: KovoTransport;
  urls: FlowUrls;
  samples?: number;
  harnessConnects?: HarnessConnect[] | null;
  privacyPools?: boolean;
  /** Declare that the RPC endpoints serve mock chain data (also detected automatically). */
  mockChainData?: boolean;
  onProgress?: (message: string) => void;
  /** Receives every private key used in the run, for assertNoSecrets before writing. */
  collectSecrets?: Uint8Array[];
}

/** Runs everything the report needs, then builds it. */
export async function runProofHarness(o: RunProofOptions): Promise<ProofReport> {
  const n = Math.max(1, Math.floor(o.samples ?? 3));
  o.collectSecrets?.push(o.identity.privateKey);
  const say = o.onProgress ?? (() => {});
  const comparisons: ProofInput["comparisons"] = [];
  for (let i = 0; i < n; i++) {
    say(`Running the three tasks without and with Kovo (${i + 1} of ${n})...`);
    comparisons.push(
      await runComparison({
        identity: o.identity,
        direct: o.direct,
        kovo: o.kovo,
        urls: o.urls,
        onSession: (s) => o.collectSecrets?.push(s.spendingPrivateKey),
      }),
    );
  }
  say("Testing a lost connection...");
  const killSwitch = await runFailClosedKillSwitch(killSwitchFlows(o.urls), { ipEchoUrl: o.urls.ipEchoUrl });
  const directIpBaseline = comparisons[0]!.direct.outcomes["paid-data"].egressIp;
  const kovoRun = comparisons[0]!.kovo;
  const fundingReceipt = o.privacyPools ? prepareCompliantFunding({ spendingAddress: kovoRun.walletUsed }) : null;
  say("Writing the report...");
  return buildProofReport({
    comparisons,
    killSwitch,
    kovoStatus: o.kovo.status,
    kovoLedgerRecords: o.kovo.ledger.records,
    localDnsQueries: o.kovo.ledger.localDnsQueriesInKovoMode,
    directEgressAttempts: o.kovo.ledger.directEgressAttemptsInKovoMode,
    harnessConnects: o.harnessConnects ?? null,
    directIpBaseline,
    urls: o.urls,
    samplesRequested: n,
    fundingReceipt,
    mockChainData: o.mockChainData === true || o.direct.ledger.mockChainResponses > 0 || o.kovo.ledger.mockChainResponses > 0,
  });
}
