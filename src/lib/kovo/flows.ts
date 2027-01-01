/**
 * The three protected tasks, run the same way in Direct and Kovo mode:
 *   1. paid-data: x402/B402 paid signal
 *   2. rpc:       chain state on BSC mainnet + testnet (block, chain ID, gas price, ERC-8004 registry
 *                 code), the spending wallet's balance and nonce, and a PancakeSwap quote.
 *                 In Kovo mode the identity address is never sent in this run; identity reads
 *                 happen only in runIdentityCheck, when requested.
 *   3. swap:      PancakeSwap V2 trade, simulated, signed, BEP-322 dry-run submission
 * Each flow's egress IP is measured once, after the flow, through the same transport.
 */
import type { Address } from "viem";
import { identityFromPrivateKey, type IdentityWallet } from "./crypto/identity";
import { randomPrivateKey } from "./crypto/keys";
import { runPaidDataFlow, type PaidDataResult } from "./paid-data";
import { readChainSnapshot, quotePancakeV2, rpcCall, RpcError, CAKE_MAINNET, type ChainSnapshot, type PancakeQuote, type RpcContext } from "./rpc";
import { isLoopbackAddress } from "./scrub";
import { createSession, publicSession, type KovoMode, type KovoSession } from "./session";
import { fundAndAnnounce, runSwapDryRun, type LiveSetupRecords, type LiveTxOptions, type SwapParams, type SwapResult } from "./swap";
import {
  KovoConfigError,
  KovoFailClosedError,
  measureEgressIp,
  type FlowName,
  type KillSwitchFlow,
  type KovoTransport,
  type Route,
} from "./transport/index";
import { CONTRACTS } from "./config";
import { encodeFunctionData, getAddress, hexToBytes, type Hex } from "viem";
import { ERC8004_IDENTITY_ABI } from "./onchain";

export interface FlowUrls {
  alphaUrl: string;
  rpcUrl: string;
  testnetRpcUrl: string;
  bep322Url: string;
  ipEchoUrl: string;
  /** IPv6-only echo; when set, every flow also measures its IPv6 egress address. */
  ipEchoV6Url?: string;
  /** The chain trades run on. Omitted: BSC Mainnet. Kovo's config (KOVO_CHAIN) defaults to BSC Testnet. */
  tradeChain?: "bsc-mainnet" | "bsc-testnet";
}

/** Live BSC Testnet broadcast for the With-Kovo trade: the sponsor and its top-up. */
export type FlowLiveTx = Omit<LiveTxOptions, "announcement">;

export interface RpcFlowResult {
  ok: boolean;
  mainnet: ChainSnapshot;
  testnet: ChainSnapshot;
  quote: PancakeQuote;
  failure: string | null;
}

export interface FlowContext {
  transport: KovoTransport;
  session: KovoSession;
  urls: FlowUrls;
  swapParams?: SwapParams;
  /** Broadcast the trade for real on BSC Testnet (Kovo mode only; never in the lost-connection test). */
  live?: FlowLiveTx;
  /** A KovoX402Settlement on BSC Testnet: with `live`, Flow 1 settles its payment on chain. */
  x402Settlement?: Address;
  /** Receives secrets used in the run (the commitment salt), so a report writer can refuse files containing them. */
  onSecret?: (secret: Uint8Array) => void;
  /** The session's one top-up and announcement, shared by Flow 1 and Flow 3 (set on first use). */
  liveSetup?: Promise<LiveSetupRecords>;
}

/** Live With-Kovo runs on BSC Testnet only. */
function liveFor(c: FlowContext): FlowLiveTx | undefined {
  return c.live && c.urls.tradeChain === "bsc-testnet" && c.session.mode === "kovo" ? c.live : undefined;
}

/** Tops up and announces the session's spending wallet once, through the transport; reused by every live flow. */
export function ensureLiveSetup(c: FlowContext, flow: FlowName): Promise<LiveSetupRecords> {
  const live = liveFor(c);
  if (!live) return Promise.reject(new KovoConfigError("Live transactions run only for the With-Kovo flows on BSC Testnet"));
  c.liveSetup ??= fundAndAnnounce(rpcCtx(c, flow), c.urls.testnetRpcUrl, c.session.spendingAddress, { ...live, announcement: c.session.announcement });
  return c.liveSetup;
}

/** A remote Nym exit cannot reach this machine's loopback address. */
export function assertReachableByExit(t: KovoTransport, url: string): void {
  if (t.mode !== "kovo" || t.status.state !== "live-nym") return;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || isLoopbackAddress(host) || host === "0.0.0.0") {
    throw new KovoConfigError(
      `${url} is a loopback address, which a remote Nym exit cannot reach. Set KOVO_PUBLIC_BASE_URL (or KOVO_ALPHA_URL / KOVO_BEP322_URL) to a public URL.`,
    );
  }
}

function rpcCtx(c: FlowContext, flow: FlowName): RpcContext {
  return { transport: c.transport, mode: c.session.mode, agent: { identityAddress: c.session.identityAddress }, flow };
}

export async function paidDataFlow(c: FlowContext): Promise<PaidDataResult> {
  assertReachableByExit(c.transport, c.urls.alphaUrl);
  const live = liveFor(c);
  const onchain = live && c.x402Settlement
    ? { rpc: rpcCtx(c, "paid-data"), rpcUrl: c.urls.testnetRpcUrl, settlementContract: c.x402Settlement, ensureFunded: () => ensureLiveSetup(c, "paid-data"), ...(live.tx ? { tx: live.tx } : {}), ...(c.onSecret ? { onSalt: (s: Hex) => c.onSecret!(hexToBytes(s)) } : {}) }
    : undefined;
  return runPaidDataFlow({ transport: c.transport, session: c.session }, { alphaUrl: c.urls.alphaUrl, ...(onchain ? { onchain } : {}) });
}

export async function rpcFlow(c: FlowContext): Promise<RpcFlowResult> {
  const ctx = rpcCtx(c, "rpc");
  // The wallet that spends: the identity in Direct mode, the stealth wallet in Kovo mode.
  const account = { role: c.session.mode === "direct" ? ("identity" as const) : ("spending" as const), address: c.session.spendingAddress };
  const mainnet = await readChainSnapshot(ctx, c.urls.rpcUrl, "bsc-mainnet", account);
  const testnet = await readChainSnapshot(ctx, c.urls.testnetRpcUrl, "bsc-testnet", account);
  const quote = await quotePancakeV2(ctx, c.urls.rpcUrl, 10n ** 15n, [getAddress(CONTRACTS.wbnb[56]), CAKE_MAINNET]);
  const ok = mainnet.chainIdMatches && testnet.chainIdMatches;
  return { ok, mainnet, testnet, quote, failure: ok ? null : "an RPC endpoint reported an unexpected chain ID" };
}

export async function swapFlow(c: FlowContext): Promise<SwapResult> {
  const testnet = c.urls.tradeChain === "bsc-testnet";
  const live = c.live && testnet && c.session.mode === "kovo" ? c.live : undefined;
  if (c.live && !live) throw new KovoConfigError("Live transactions run only for the With-Kovo trade on BSC Testnet (KOVO_CHAIN=bsc-testnet)");
  if (!live) assertReachableByExit(c.transport, c.urls.bep322Url);
  return runSwapDryRun(rpcCtx(c, "swap"), {
    rpcUrl: testnet ? c.urls.testnetRpcUrl : c.urls.rpcUrl,
    bep322Url: c.urls.bep322Url,
    account: c.session.spendingAccount,
    params: c.swapParams,
    chainId: testnet ? 97 : 56,
    ...(live ? { live: { ...live, announcement: c.session.announcement, setup: () => ensureLiveSetup(c, "swap") } } : {}),
  });
}

export interface FlowOutcome<T = unknown> {
  flow: FlowName;
  ok: boolean;
  refused: boolean;
  errorName: string | null;
  error: string | null;
  route: Route;
  destinationHost: string;
  durationMs: number;
  egressIp: string | null;
  egressIpError: string | null;
  /** IPv6 egress, when an IPv6 echo is configured and the route has IPv6. */
  egressIpV6: string | null;
  egressIpV6Error: string | null;
  data: T | null;
}

export interface FlowRun {
  mode: KovoMode;
  transport: { state: string; label: string; route: Route; claimsNymExit: boolean };
  session: ReturnType<typeof publicSession>;
  walletUsed: Address;
  outcomes: {
    "paid-data": FlowOutcome<PaidDataResult>;
    rpc: FlowOutcome<RpcFlowResult>;
    swap: FlowOutcome<SwapResult>;
  };
  leaks: { directEgressAttemptsInKovoMode: number; localDnsQueriesInKovoMode: number };
  ranAt: string;
}

async function runOne<T extends { ok: boolean }>(
  c: FlowContext,
  flow: FlowName,
  destination: string,
  fn: () => Promise<T>,
): Promise<FlowOutcome<T>> {
  const started = performance.now();
  const out: FlowOutcome<T> = {
    flow,
    ok: false,
    refused: false,
    errorName: null,
    error: null,
    route: c.transport.route,
    destinationHost: new URL(destination).host,
    durationMs: 0,
    egressIp: null,
    egressIpError: null,
    egressIpV6: null,
    egressIpV6Error: null,
    data: null,
  };
  try {
    out.data = await c.transport.guard(fn);
    out.ok = out.data.ok;
  } catch (e) {
    out.refused = e instanceof KovoFailClosedError;
    out.errorName = (e as Error).name;
    out.error = (e as Error).message;
    // A live trade that already mined its top-up or announce reports them even when it then stops.
    out.data = ((e as { partialResult?: T }).partialResult ?? null) as T | null;
  }
  out.durationMs = Math.round(performance.now() - started);
  if (!out.refused) {
    try {
      out.egressIp = await c.transport.guard(() => measureEgressIp(c.transport, c.urls.ipEchoUrl, flow));
    } catch (e) {
      out.egressIpError = (e as Error).message;
    }
    if (c.urls.ipEchoV6Url) {
      try {
        out.egressIpV6 = await c.transport.guard(() => measureEgressIp(c.transport, c.urls.ipEchoV6Url!, flow));
      } catch (e) {
        out.egressIpV6Error = (e as Error).message; // no IPv6 on this route: recorded, not an error
      }
    }
  }
  return out;
}

/** Runs the three flows in the session's mode through the given transport. */
export async function runThreeFlows(c: FlowContext): Promise<FlowRun> {
  if (c.transport.mode !== c.session.mode) throw new Error("transport mode and session mode differ");
  const paid = await runOne(c, "paid-data", c.urls.alphaUrl, () => paidDataFlow(c));
  const rpc = await runOne(c, "rpc", c.urls.rpcUrl, () => rpcFlow(c));
  const swapDestination = c.live && c.session.mode === "kovo" && c.urls.tradeChain === "bsc-testnet" ? c.urls.testnetRpcUrl : c.urls.bep322Url;
  const swap = await runOne(c, "swap", swapDestination, () => swapFlow(c));
  return {
    mode: c.session.mode,
    transport: {
      state: c.transport.mode === "direct" ? "direct" : c.transport.status.state,
      label: c.transport.mode === "direct" ? "Direct (no proxy)" : c.transport.status.label,
      route: c.transport.route,
      claimsNymExit: c.transport.mode === "kovo" && c.transport.status.claimsNymExit,
    },
    session: publicSession(c.session),
    walletUsed: c.session.spendingAddress,
    outcomes: { "paid-data": paid, rpc, swap },
    leaks: {
      directEgressAttemptsInKovoMode: c.transport.ledger.directEgressAttemptsInKovoMode,
      localDnsQueriesInKovoMode: c.transport.ledger.localDnsQueriesInKovoMode,
    },
    ranAt: new Date().toISOString(),
  };
}

export interface ComparisonRow {
  detail: string;
  withoutKovo: string;
  withKovo: string;
  changed: boolean;
}

const show = (v: unknown) => (v === null || v === undefined || v === "" ? "not sent" : String(v));

/** The "What changed" table: only rows that really differ are marked changed. */
export function compareRuns(direct: FlowRun, kovo: FlowRun): ComparisonRow[] {
  const dPaid = direct.outcomes["paid-data"].data;
  const kPaid = kovo.outcomes["paid-data"].data;
  const dObs = dPaid?.sellerObserved;
  const kObs = kPaid?.sellerObserved;
  const dSwap = direct.outcomes.swap.data;
  const kSwap = kovo.outcomes.swap.data;
  const headers = (o: typeof dObs) => (o ? Object.keys(o.identifyingHeaders).sort().join(", ") || "none" : "unknown");
  const rows: Omit<ComparisonRow, "changed">[] = [
    { detail: "Route", withoutKovo: direct.transport.label, withKovo: kovo.transport.label },
    { detail: "Wallet used to pay", withoutKovo: show(dPaid?.receipt?.payer), withKovo: show(kPaid?.receipt?.payer) },
    { detail: "Wallet used to sign the trade", withoutKovo: show(dSwap?.signedTx.recoveredSigner), withKovo: show(kSwap?.signedTx.recoveredSigner) },
    // Only when the With-Kovo payment settled on chain, so dry runs keep the same rows.
    ...(kovo.outcomes["paid-data"].data?.settlement && kovo.outcomes["paid-data"].data.receiptVerified
      ? [{ detail: "Payment", withoutKovo: direct.outcomes["paid-data"].data?.settlement ? `settled: ${direct.outcomes["paid-data"].data.settlement.txHash}` : "signed but not settled", withKovo: `settled on BSC Testnet: ${kovo.outcomes["paid-data"].data.settlement.txHash}` }]
      : []),
    // Only when the With-Kovo trade was broadcast, so dry runs keep the same rows.
    ...(kSwap?.broadcast ? [{ detail: "Trade", withoutKovo: dSwap?.broadcast ? `broadcast: ${dSwap.txHash}` : "signed dry run, not broadcast", withKovo: `broadcast on BSC Testnet: ${kSwap.txHash}` }] : []),
    { detail: "Public identity pays and signs", withoutKovo: direct.session.identityIsSpender ? "yes" : "no", withKovo: kovo.session.identityIsSpender ? "yes" : "no" },
    { detail: "IP address the seller saw", withoutKovo: dObs?.callerIp ?? "not recorded", withKovo: kObs?.callerIp ?? "not recorded" },
    { detail: "resource_url the seller received", withoutKovo: show(dObs?.resourceUrl), withKovo: show(kObs?.resourceUrl) },
    { detail: "description the seller received", withoutKovo: show(dObs?.description), withKovo: show(kObs?.description) },
    { detail: "reason the seller received", withoutKovo: show(dObs?.reason), withKovo: show(kObs?.reason) },
    { detail: "Identifying headers the seller received", withoutKovo: headers(dObs), withKovo: headers(kObs) },
    { detail: "Payment authorization fields", withoutKovo: dPaid?.authorizationFieldsSent.join(", ") ?? "unknown", withKovo: kPaid?.authorizationFieldsSent.join(", ") ?? "unknown" },
  ];
  for (const f of ["paid-data", "rpc", "swap"] as const) {
    rows.push({ detail: `Egress IP (${f})`, withoutKovo: show(direct.outcomes[f].egressIp), withKovo: show(kovo.outcomes[f].egressIp) });
    if (direct.outcomes[f].egressIpV6 || kovo.outcomes[f].egressIpV6) {
      rows.push({ detail: `Egress IPv6 (${f})`, withoutKovo: direct.outcomes[f].egressIpV6 ?? "none", withKovo: kovo.outcomes[f].egressIpV6 ?? "none" });
    }
  }
  return rows.map((r) => ({ ...r, changed: r.withoutKovo !== r.withKovo }));
}

/** Direct run, then Kovo run, with the same identity. */
export async function runComparison(opts: {
  identity: IdentityWallet;
  direct: KovoTransport;
  kovo: KovoTransport;
  urls: FlowUrls;
  sessionLabel?: string;
  swapParams?: SwapParams;
  /** Called with each session created, e.g. so a report writer can check no key leaked. */
  onSession?: (s: KovoSession) => void;
  /** Broadcast the With-Kovo trade on BSC Testnet. The Without-Kovo trade stays a signed dry run. */
  live?: FlowLiveTx;
  /** With `live`: settle the With-Kovo x402 payment on chain through this KovoX402Settlement. */
  x402Settlement?: Address;
  /** Receives secrets used in the run (the commitment salt), for a report writer's leak check. */
  onSecret?: (secret: Uint8Array) => void;
}) {
  const directSession = createSession({ mode: "direct", identity: opts.identity });
  const kovoSession = createSession({ mode: "kovo", identity: opts.identity, sessionLabel: opts.sessionLabel });
  opts.onSession?.(directSession);
  opts.onSession?.(kovoSession);
  const directRun = await runThreeFlows({
    transport: opts.direct,
    session: directSession,
    urls: opts.urls,
    swapParams: opts.swapParams,
  });
  const kovoRun = await runThreeFlows({
    transport: opts.kovo,
    session: kovoSession,
    urls: opts.urls,
    swapParams: opts.swapParams,
    ...(opts.live ? { live: opts.live } : {}),
    ...(opts.x402Settlement ? { x402Settlement: opts.x402Settlement } : {}),
    ...(opts.onSecret ? { onSecret: opts.onSecret } : {}),
  });
  return { direct: directRun, kovo: kovoRun, changes: compareRuns(directRun, kovoRun) };
}

/**
 * The three full flows for the lost-connection test. Each runs with a throwaway in-memory
 * identity (nothing is written to disk) and a fresh Kovo session.
 */
export function killSwitchFlows(urls: FlowUrls): KillSwitchFlow[] {
  const identity = identityFromPrivateKey(randomPrivateKey());
  const ctx = (t: KovoTransport): FlowContext => ({ transport: t, session: createSession({ mode: "kovo", identity }), urls });
  return [
    { flow: "paid-data", description: "Buying market data (x402/B402 paid signal)", run: (t) => paidDataFlow(ctx(t)) },
    { flow: "rpc", description: "Checking BNB Chain (chain and spending-wallet reads, mainnet + testnet)", run: (t) => rpcFlow(ctx(t)) },
    { flow: "swap", description: "Preparing a trade (PancakeSwap V2, BEP-322 dry run)", run: (t) => swapFlow(ctx(t)) },
  ];
}

export interface IdentityCheckResult {
  ok: boolean;
  identityAddress: Address;
  route: Route;
  transportLabel: string;
  mainnet: ChainSnapshot;
  testnet: ChainSnapshot;
  failure: string | null;
  note: string;
}

/**
 * The ERC-8004 identity wallet's balance, nonce, and registry reads on mainnet and testnet.
 * Runs only when requested, never as part of a spending run. In Kovo mode it goes through the
 * selected transport and fails closed like every other request (KovoFailClosedError propagates).
 */
export async function runIdentityCheck(opts: {
  transport: KovoTransport;
  identity: IdentityWallet;
  urls: Pick<FlowUrls, "rpcUrl" | "testnetRpcUrl">;
}): Promise<IdentityCheckResult> {
  const t = opts.transport;
  return t.guard(async () => {
    const ctx: RpcContext = { transport: t, mode: t.mode, agent: { identityAddress: opts.identity.address }, flow: "rpc" };
    const account = { role: "identity" as const, address: opts.identity.address };
    const mainnet = await readChainSnapshot(ctx, opts.urls.rpcUrl, "bsc-mainnet", account);
    const testnet = await readChainSnapshot(ctx, opts.urls.testnetRpcUrl, "bsc-testnet", account);
    // The identity's ERC-8004 registration on BSC Testnet (an identity-only read, never in a spending run).
    try {
      const data = encodeFunctionData({ abi: ERC8004_IDENTITY_ABI, functionName: "balanceOf", args: [opts.identity.address] });
      const held = BigInt(await rpcCall<Hex>(ctx, opts.urls.testnetRpcUrl, "eth_call", [{ to: testnet.erc8004Registry.address, data }, "latest"]));
      testnet.registeredOnChain = held > 0n;
      testnet.registrationNote = held > 0n ? `Registered on BSC Testnet (${held} agent identit${held === 1n ? "y" : "ies"}).` : "Not registered on BSC Testnet yet: run `kovo register-identity --live-tx`.";
    } catch (e) {
      if (!(e instanceof RpcError)) throw e;
      testnet.registrationNote = `Could not read the BSC Testnet registration: ${e.message}`;
    }
    const ok = mainnet.chainIdMatches && testnet.chainIdMatches;
    return {
      ok,
      identityAddress: opts.identity.address,
      route: t.route,
      transportLabel: t.mode === "direct" ? "Direct (no proxy)" : t.status.label,
      mainnet,
      testnet,
      failure: ok ? null : "an RPC endpoint reported an unexpected chain ID",
      note: "Separate from spending runs, so the RPC provider does not see the identity and spending wallet in the same run.",
    };
  });
}

/** Default flow URLs from config: demo seller and simulator on the public base URL, else local. */
export function flowUrlsFromConfig(c: {
  alphaUrl?: string;
  bep322Url?: string;
  publicBaseUrl?: string;
  baseUrl: string;
  bscRpcUrl: string;
  bscTestnetRpcUrl: string;
  ipEchoUrl: string;
  ipEchoV6Url?: string;
  chain?: "bsc-mainnet" | "bsc-testnet";
}): FlowUrls {
  const base = (c.publicBaseUrl ?? c.baseUrl).replace(/\/+$/, "");
  return {
    alphaUrl: c.alphaUrl ?? `${base}/api/v1/alpha`,
    bep322Url: c.bep322Url ?? `${base}/api/v1/bep322`,
    rpcUrl: c.bscRpcUrl,
    testnetRpcUrl: c.bscTestnetRpcUrl,
    ipEchoUrl: c.ipEchoUrl,
    ...(c.ipEchoV6Url ? { ipEchoV6Url: c.ipEchoV6Url } : {}),
    ...(c.chain ? { tradeChain: c.chain } : {}),
  };
}
