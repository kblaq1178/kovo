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
import { killSwitchFlows, runComparison, type ComparisonRow, type FlowRun, type FlowUrls , type FlowLiveTx } from "./flows";
import type { SwapParams } from "./swap";
import { SCRUBBED_HEADERS, isLoopbackAddress, normalizeIp } from "./scrub";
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
      directDnsRetries: number;
      scrubbedHeaders: string[];
    };
    dnsCheck: {
      localDnsQueries: number;
      proxyConnects: { domain: number; ipv4: number; ipv6: number } | null;
      verdict: string;
    };
  };
  part2_sourceIp: {
    /** The direct IP baseline (masked in saved live reports). */
    directIp: string | null;
    /** Every address measured directly, across all samples (masked in saved live reports). */
    directIps: string[];
    /** Every exit address measured through the transport, IPv4 and IPv6, across all samples. */
    exitIps: string[];
    exitIpsV4: string[];
    exitIpsV6: string[];
    /** Every address the seller and trade endpoint saw in Kovo mode, and whether it is a measured exit. */
    kovoAddressesSeen: { where: "seller" | "trade endpoint"; run: number; ip: string; verifiedExit: boolean }[];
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
        /** On-chain settlement only: the mined KovoX402Settlement.pay transaction. */
        settlementTxHash?: string;
        settlementExplorerUrl?: string;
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
        broadcast: boolean;
        note: string;
        forwardedHeaders: "trusted" | "not-trusted" | null;
        chainId?: number;
        /** Live BSC Testnet runs only: the mined swap and the transactions before it. */
        txHash?: string | null;
        explorerUrl?: string | null;
        onchain?: { label: string; txHash: string; blockNumber: number; gasUsed: string; explorerUrl: string }[];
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
    /** Live runs only: each BSC Testnet transaction, broadcast to mined receipt, through the transport. */
    onchain?: { tx: string; kovo: LatencyStats | null; direct: null }[];
    /** Live runs only: what the flow times include, where the two sides are not like for like. */
    notes?: string[];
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
  /** DNS-failure retries made in the direct comparison (recorded; never in Kovo mode). */
  directDnsRetries?: number;
}

const hostOf = (u: string) => new URL(u).host;
const v = (x: string | null | undefined) => x ?? "not sent";

/** The limits for a run that broadcast real BSC Testnet transactions. */
export function liveLimits(on: { trade: boolean; payment: boolean } = { trade: true, payment: false }): string[] {
  return LIMITS.flatMap((l) =>
    on.payment && l === "Payments are signed but not settled: no tokens move."
      ? ["With Kovo, the x402 payment was settled on BSC Testnet (0.0001 tBNB, test funds) through KovoX402Settlement and checked by the seller on chain. The Without-Kovo payment stays signed but not settled."]
      : on.trade && l === "Trades are a signed dry run, not broadcast."
      ? [
          "With Kovo, trades were broadcast on BSC Testnet (test funds only). The Without-Kovo trade stays a signed dry run, so the identity spends nothing.",
          "A testnet sponsor funds each spending wallet in a public transaction, which links the sponsor and the spending wallet on chain. Privacy Pools replaces the sponsor.",
        ]
      : [l],
  );
}

export const LIMITS = [
  "Transactions on BNB Chain remain public, including trade amounts.",
  "Sending funds straight from the public identity wallet to the spending wallet can link the two.",
  "Nym adds latency (seconds), so Kovo is not for high-frequency trading.",
  "Kovo cannot protect against a compromised operator machine.",
  "Payments are signed but not settled: no tokens move.",
  "Trades are a signed dry run, not broadcast.",
  "Privacy Pools funding, when shown, is simulated.",
  "The ERC-8004 identity is registered only with `kovo register-identity` on BSC Testnet, separately from spending runs; this report does not read the registration.",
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
  // Both echo services (IPv4 and, when configured, IPv6) are measured directly.
  const echoHosts = [...new Set([input.urls.ipEchoUrl, input.urls.ipEchoV6Url].filter((u): u is string => !!u).map(hostOf))];
  const settledAny = input.comparisons.some((c) => c.kovo.outcomes["paid-data"].data?.settlement);
  const clearnetExceptions: ClearnetException[] = [
    { name: "Direct IP baseline", destination: echoHosts.join(", "), reason: `Measures the operator's real IP${echoHosts.length > 1 ? " (IPv4 and IPv6)" : ""} for the comparison in Part 2. Carries no agent traffic.`, expected: true },
    { name: "Browser to the Kovo website's own API", destination: "the website's own origin", reason: "The page talks to its own server, which then runs the flows. Not agent traffic.", expected: true },
    ...(settledAny
      ? [{ name: "Seller's on-chain receipt check", destination: hostOf(input.urls.testnetRpcUrl), reason: "The demo seller reads each payment's receipt from BSC Testnet over its own connection, to verify the settlement before serving. It is the seller's connection, not the agent's, and sends only the public transaction hash.", expected: true }]
      : []),
    { name: "Without-Kovo comparison runs", destination: [...new Set([hostOf(input.urls.alphaUrl), hostOf(input.urls.rpcUrl), hostOf(input.urls.testnetRpcUrl), hostOf(input.urls.bep322Url), ...echoHosts])].join(", "), reason: "Deliberately sent directly to show what leaks without Kovo.", expected: true },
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

  // Part 2: every sample counts, IPv4 and IPv6.
  const runs = input.comparisons;
  const kovoRuns = runs.map((c) => c.kovo);
  const directRuns = runs.map((c) => c.direct);
  const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x).map(normalizeIp))];
  const exitIpsV4 = uniq(kovoRuns.flatMap((r) => FLOW_NAMES.map((f) => r.outcomes[f].egressIp)));
  const exitIpsV6 = uniq(kovoRuns.flatMap((r) => FLOW_NAMES.map((f) => r.outcomes[f].egressIpV6)));
  const exitIps = [...exitIpsV4, ...exitIpsV6];
  const directIps = uniq([
    input.directIpBaseline,
    st.directIp,
    ...directRuns.flatMap((r) => FLOW_NAMES.flatMap((f) => [r.outcomes[f].egressIp, r.outcomes[f].egressIpV6])),
    ...directRuns.map((r) => r.outcomes["paid-data"].data?.sellerObserved?.callerIp),
    ...directRuns.map((r) => r.outcomes.swap.data?.submission.observed?.callerIp),
  ]);
  const directIp = input.directIpBaseline ?? st.directIp ?? direct.outcomes["paid-data"].egressIp;
  const kovoAddressesSeen = kovoRuns.flatMap((r, i) =>
    ([
      ["seller", r.outcomes["paid-data"].data?.sellerObserved?.callerIp],
      ["trade endpoint", r.outcomes.swap.data?.submission.observed?.callerIp],
    ] as const)
      .filter(([, ip]) => !!ip)
      .map(([where, ip]) => ({ where, run: i + 1, ip: normalizeIp(ip!), verifiedExit: exitIps.includes(normalizeIp(ip!)) })),
  );
  const leakedToServices = kovoAddressesSeen.filter((a) => directIps.includes(a.ip) && !isLoopbackAddress(a.ip));
  const unverifiedSeen = kovoAddressesSeen.filter((a) => !a.verifiedExit && !isLoopbackAddress(a.ip));
  const allExitsMeasured = kovoRuns.every((r) => FLOW_NAMES.every((f) => !!r.outcomes[f].egressIp));
  const differ = directIps.length && exitIps.length ? exitIps.every((ip) => !directIps.includes(ip)) : null;
  // Claimed only for proven live Nym: every flow in every sample measured an exit, no exit equals any
  // direct address (IPv4 or IPv6), and every address the services saw is a measured Nym exit.
  const ipIsolationClaimed =
    liveNym && st.claimsNymExit && differ === true && allExitsMeasured && leakedToServices.length === 0 && unverifiedSeen.length === 0;
  const runsOk = (sideRuns: FlowRun[]) => sideRuns.map((r) => FLOW_NAMES.every((f) => r.outcomes[f].ok));
  const allKovoDone = runsOk(kovoRuns).every(Boolean);
  const completionDetail = (sideRuns: FlowRun[]) => {
    const failures = sideRuns.flatMap((r, i) => FLOW_NAMES.filter((f) => !r.outcomes[f].ok).map((f) => `run ${i + 1} ${f}: ${r.outcomes[f].error ?? (r.outcomes[f].data as { failure?: string } | null)?.failure ?? "failed"}`));
    return `${runsOk(sideRuns).filter(Boolean).length}/${sideRuns.length} runs completed all three flows${failures.length ? `; ${failures.join("; ")}` : ""}`;
  };
  const honesty = ipIsolationClaimed
    ? `Live Nym Mixnet: in all ${runs.length} runs every flow left through a Nym exit (${exitIps.join(", ")}); every address the seller and trade endpoint saw was one of these measured exits; none matched the operator's own addresses (${directIps.join(", ")}).`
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
      settlement: d.settlement && d.receiptVerified ? "settled on BSC Testnet and mined (KovoX402Settlement)" : "signed authorization (not settled)",
      forwardedHeaders: d.sellerObserved?.forwardedHeaders ?? null,
      ...(d.settlement ? { settlementTxHash: d.settlement.txHash, settlementExplorerUrl: d.settlement.explorerUrl } : {}),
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
      broadcast: d.broadcast,
      note: d.note,
      forwardedHeaders: d.submission.observed?.forwardedHeaders ?? null,
      chainId: d.chainId,
      ...(d.live
        ? {
            txHash: d.txHash,
            explorerUrl: d.explorerUrl,
            onchain: [d.live.topUp, d.live.announce, d.live.swap]
              .filter((t): t is NonNullable<typeof t> => !!t)
              .map((t) => ({ label: t.label, txHash: t.txHash, blockNumber: t.blockNumber, gasUsed: t.gasUsed, explorerUrl: t.explorerUrl })),
          }
        : {}),
    };
  };

  // Part 3: what the seller and trade endpoint received, in every Kovo run.
  const kPaid = kovo.outcomes["paid-data"].data;
  const sellerSeen = kovoRuns.map((r) => r.outcomes["paid-data"].data?.sellerObserved ?? null);
  const settledRuns = kovoRuns.filter((r) => r.outcomes["paid-data"].data?.settlement);
  const subSeenAll = kovoRuns.map((r) => r.outcomes.swap.data?.submission.observed ?? null);
  const everyRun = <T,>(obs: (T | null)[], ok: (o: T) => boolean, describe: (o: T) => string, missing: string): Pick<Check, "pass" | "detail"> => {
    if (obs.every((o) => o === null)) return { pass: null, detail: missing };
    const bad = obs.map((o, i) => (o === null ? `run ${i + 1}: not observed` : ok(o) ? null : `run ${i + 1}: ${describe(o)}`)).filter(Boolean);
    return { pass: bad.length === 0, detail: bad.length ? bad.join("; ") : `all ${obs.length} runs: ${describe(obs.find((o) => o !== null)!)}` };
  };
  const metadataLeakCheck: Check[] = [
    { name: "Seller received no resource_url, description, or reason", ...everyRun(sellerSeen, (o) => !o.resourceUrl && !o.description && !o.reason, (o) => `resource_url: ${v(o.resourceUrl)}; description: ${v(o.description)}; reason: ${v(o.reason)}`, "paid-data flow did not complete") },
    { name: "Seller received no identifying headers", ...everyRun(sellerSeen, (o) => Object.keys(o.identifyingHeaders).length === 0, (o) => Object.keys(o.identifyingHeaders).join(", ") || "none", "paid-data flow did not complete") },
    {
      name: settledRuns.length ? "Payment authorization carried only scheme, payer, signature, nonce, expiry, mac (and txHash when settled on chain)" : "Payment authorization carried only scheme, payer, signature, nonce, expiry, mac",
      ...everyRun(sellerSeen, (o) => (o.authorizationFields.join(",") === "scheme,payer,signature,nonce,expiry,mac" || (settledRuns.length > 0 && o.authorizationFields.join(",") === "scheme,payer,signature,nonce,expiry,mac,txHash")) && !o.embeddedChallenge, (o) => o.authorizationFields.join(", "), "paid-data flow did not complete"),
    },
    { name: "Trade submission endpoint received no identifying headers", ...everyRun(subSeenAll, (o) => Object.keys(o.identifyingHeaders).length === 0, (o) => Object.keys(o.identifyingHeaders).join(", ") || "none", "not reported by this endpoint") },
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
  const liveRuns = kovoRuns.filter((r) => r.outcomes.swap.data?.live);
  const sponsored = kovo.outcomes.swap.data?.live ?? null;
  const rows = [
    { detail: "ERC-8004 identity", direct: identityAddr, kovo: kovo.session.identityAddress },
    { detail: "x402 payer", direct: v(dPayer), kovo: v(kPayer) },
    { detail: "BSC swapper (trade signer)", direct: v(dSwapSigner), kovo: v(kSwapSigner) },
    { detail: "Identity equals payer", direct: yn(eq(dPayer)), kovo: yn(eq(kPayer)) },
    { detail: "Identity equals swapper", direct: yn(eq(dSwapSigner)), kovo: yn(eq(kSwapSigner)) },
    { detail: "Identifying headers the seller received", direct: headersSeen(direct), kovo: headersSeen(kovo) },
    { detail: "Spending wallet source", direct: "the public identity wallet", kovo: `fresh ERC-5564 stealth address (view tag ${kovo.session.announcement?.viewTag ?? "?"}, key recovery verified: ${yn(kovo.session.verification?.recoveredKeyMatches ?? null)})` },
    {
      detail: "Funding source",
      direct: "not funded (dry run)",
      kovo: sponsored
        ? `${sponsored.sponsorLabel}${sponsored.topUp ? `: ${sponsored.topUp.explorerUrl}` : ` (skipped: ${sponsored.topUpSkipped})`}`
        : funding ? "0xbow Privacy Pools v2 (Simulated)" : "not funded (dry run)",
    },
    {
      detail: "Funding unlinkability",
      direct: "n/a: the identity pays directly",
      kovo: sponsored
        ? `not shown: the sponsor ${sponsored.sponsor} funded the spending wallet in a public transaction, which links them on chain until Privacy Pools replaces the sponsor`
        : funding ? `Simulated only: inclusion proof ${funding.inclusionProof.verified ? "verifies" : "fails"}; no deposit made` : "not shown; funding the spending wallet straight from the identity would link them",
    },
  ];

  const summary: Check[] = [
    { name: "Three flows completed With Kovo", pass: allKovoDone, detail: completionDetail(kovoRuns) },
    { name: "Three flows completed Without Kovo", pass: runsOk(directRuns).every(Boolean), detail: `${completionDetail(directRuns)}${input.directDnsRetries ? `; ${input.directDnsRetries} DNS retries in the direct comparison` : ""}` },
    (() => {
      // Per run: the wallet must not be the identity, and it must be the one that paid and signed.
      const problems = kovoRuns.flatMap((r, i) => {
        const payer = r.outcomes["paid-data"].data?.receipt?.payer ?? null;
        const signer = r.outcomes.swap.data?.signedTx.recoveredSigner ?? null;
        const p: string[] = [];
        if (r.walletUsed === identityAddr) p.push(`run ${i + 1}: the spending wallet is the identity`);
        if (!payer) p.push(`run ${i + 1}: no payment receipt (paid-data flow did not complete)`);
        else if (payer !== r.walletUsed) p.push(`run ${i + 1}: paid by ${payer}, not the spending wallet`);
        if (!signer) p.push(`run ${i + 1}: no signed trade (trade flow did not complete)`);
        else if (signer !== r.walletUsed) p.push(`run ${i + 1}: trade signed by ${signer}, not the spending wallet`);
        return p;
      });
      return {
        name: "Spending wallet differs from the public identity",
        pass: problems.length === 0,
        detail: problems.length ? problems.join("; ") : `identity ${identityAddr}; all ${kovoRuns.length} runs paid and signed by their own new wallet (first: ${kovo.walletUsed})`,
      };
    })(),
    { name: "Payment details removed", pass: metadataLeakCheck.every((c) => c.pass !== false) && metadataLeakCheck.slice(0, 3).every((c) => c.pass === true), detail: "see Part 3" },
    { name: "Lost-connection test", pass: input.killSwitch.passed, detail: input.killSwitch.summary },
    { name: "No direct requests or local DNS lookups in Kovo mode", pass: directEgressCheck.pass && dnsLeakCheck.pass, detail: `${directEgressCheck.detail}; ${input.localDnsQueries} local DNS lookups` },
    {
      name: "Every address the services saw in Kovo mode is a measured Nym exit",
      pass: liveNym ? unverifiedSeen.length === 0 && leakedToServices.length === 0 : null,
      detail: liveNym
        ? `${kovoAddressesSeen.length} addresses seen; ${kovoAddressesSeen.length - unverifiedSeen.length} verified; ${unverifiedSeen.length} not verified; ${leakedToServices.length} matched the operator's own addresses`
        : "applies to live Nym runs only",
    },
    {
      name: "Trade broadcast and mined on BSC Testnet (live runs only)",
      pass: liveRuns.length ? kovoRuns.every((r) => r.outcomes.swap.data?.broadcast === true && !!r.outcomes.swap.data.txHash) : null,
      detail: liveRuns.length
        ? kovoRuns.map((r, i) => `run ${i + 1}: ${r.outcomes.swap.data?.explorerUrl ?? r.outcomes.swap.data?.failure ?? r.outcomes.swap.error ?? "not broadcast"}`).join("; ")
        : "signed dry runs; nothing was broadcast",
    },
    {
      name: "Payment settled on BSC Testnet (live runs only)",
      pass: settledRuns.length ? kovoRuns.every((r) => !!r.outcomes["paid-data"].data?.settlement && r.outcomes["paid-data"].data.receiptVerified) : null,
      detail: settledRuns.length
        ? kovoRuns.map((r, i) => `run ${i + 1}: ${r.outcomes["paid-data"].data?.settlement?.explorerUrl ?? r.outcomes["paid-data"].data?.failure ?? r.outcomes["paid-data"].error ?? "not settled"}${r.outcomes["paid-data"].data?.settlement && !r.outcomes["paid-data"].data.receiptVerified ? " (not accepted by the seller)" : ""}`).join("; ")
        : "signed authorizations; nothing was settled",
    },
    { name: "IP address hidden (Live Nym only)", pass: ipIsolationClaimed ? true : null, detail: ipIsolationClaimed ? `exits ${exitIps.join(", ")} vs direct ${directIps.join(", ")}` : "not claimed for this run" },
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
        directDnsRetries: input.directDnsRetries ?? 0,
        scrubbedHeaders: [...SCRUBBED_HEADERS],
      },
      dnsCheck: { localDnsQueries: input.localDnsQueries, proxyConnects: connects, verdict: dnsVerdict },
    },
    part2_sourceIp: {
      directIp,
      directIps,
      exitIps,
      exitIpsV4,
      exitIpsV6,
      kovoAddressesSeen,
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
    part4_latency: { transportLabel: st.label, samplesRequested: input.samplesRequested, flows: latency, ...onchainLatency(kovoRuns) },
    appendix_identityAndFunding: { rows, fundingReceipt: funding },
    whatChanged: first.changes,
    limits: liveRuns.length || settledRuns.length ? liveLimits({ trade: liveRuns.length > 0, payment: settledRuns.length > 0 }) : LIMITS,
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
  /** Broadcast the With-Kovo trades on BSC Testnet. */
  live?: FlowLiveTx;
  swapParams?: SwapParams;
  x402Settlement?: `0x${string}`;
}

/** Live runs: each on-chain transaction's broadcast-to-receipt time through the transport, and notes. */
function onchainLatency(kovoRuns: FlowRun[]): Pick<ProofReport["part4_latency"], "onchain" | "notes"> {
  const order: string[] = [];
  const times = new Map<string, number[]>();
  for (const r of kovoRuns) {
    const live = r.outcomes.swap.data?.live;
    const txs = [live?.topUp, live?.announce, r.outcomes["paid-data"].data?.settlement, live?.swap];
    for (const t of txs) {
      if (!t || t.durationMs === undefined) continue;
      if (!times.has(t.label)) { times.set(t.label, []); order.push(t.label); }
      times.get(t.label)!.push(t.durationMs);
    }
  }
  if (!order.length) return {};
  const settled = kovoRuns.some((r) => r.outcomes["paid-data"].data?.settlement);
  return {
    onchain: order.map((tx) => ({ tx, kovo: latencyStats(times.get(tx)!), direct: null })),
    notes: [
      ...(settled ? ["With Kovo, paid-data includes the session's one sponsor top-up, the ERC-5564 announce and the on-chain settlement; without Kovo it is a signed authorization only. The two paid-data times are not like for like."] : []),
      "With Kovo, the trade is broadcast and mined; without Kovo it is a signed dry run. The two trade times are not like for like.",
      "On-chain transactions have no without-Nym baseline: without Kovo nothing is broadcast or settled, so the public identity never spends.",
    ],
  };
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
        onSecret: (b) => o.collectSecrets?.push(b),
        ...(o.swapParams ? { swapParams: o.swapParams } : {}),
        ...(o.live ? { live: o.live } : {}),
        ...(o.x402Settlement ? { x402Settlement: o.x402Settlement } : {}),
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
    directDnsRetries: o.direct.ledger.directDnsRetries,
  });
}
