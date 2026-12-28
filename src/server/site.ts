/**
 * Server-side state and actions for the website's API routes.
 * One seller and one BEP-322 simulator per server process; one transport resolution, refreshed
 * when it is not usable; a fresh request ledger for every run.
 */
import { loadConfig, loadTestnetSponsor, type KovoConfig } from "../lib/kovo/config";
import { loadOrCreateIdentity, publicIdentity, type IdentityWallet } from "../lib/kovo/crypto/identity";
import { Bep322Simulator } from "../lib/kovo/bep322";
import { AlphaSeller , sellerOnchain } from "../lib/kovo/seller";
import { killSwitchFlows, runComparison, runThreeFlows, type ComparisonRow, type FlowLiveTx, type FlowRun, type FlowUrls } from "../lib/kovo/flows";
import { runProofHarness, type ProofReport } from "../lib/kovo/proof";
import { renderProofMarkdown, reportToJson } from "../lib/kovo/proof-render";
import { isLoopbackAddress } from "../lib/kovo/scrub";
import { createSession, publicSession, type KovoSession } from "../lib/kovo/session";
import {
  EgressLedger,
  KovoTransport,
  LocalMixnetHarness,
  resolveTransport,
  runFailClosedKillSwitch,
  type KillSwitchResult,
  type ResolvedTransport,
  type TransportStatus,
} from "../lib/kovo/transport";

interface SiteState {
  seller?: AlphaSeller;
  simulator?: Bep322Simulator;
  identity?: IdentityWallet;
  resolved?: { r: ResolvedTransport; at: number; key: string };
  latest?: { snapshot: DemoSnapshot; at: number };
  running?: Promise<DemoSnapshot>;
  /** When the last live BSC Testnet run started (one per cooldown, so visitors cannot drain the sponsor). */
  lastLiveAt?: number;
  jobs?: Map<string, ReportJob>;
}
const g = globalThis as typeof globalThis & { __kovoSite?: SiteState };
const state: SiteState = (g.__kovoSite ??= {});

export class SiteError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export const config = (): KovoConfig => loadConfig();

export function seller(): AlphaSeller {
  return (state.seller ??= new AlphaSeller({ macKey: config().challengeMacKey, trustProxy: config().trustProxy, ...sellerOnchain(config()) }));
}
export function simulator(): Bep322Simulator {
  return (state.simulator ??= new Bep322Simulator({ trustProxy: config().trustProxy }));
}
export function identity(): IdentityWallet {
  return (state.identity ??= loadOrCreateIdentity(config().dataDir));
}

/**
 * The origin Flows 1 and 3 call back to. KOVO_PUBLIC_BASE_URL wins. Otherwise the request's own
 * origin, accepted only when it is loopback or the configured KOVO_BASE_URL, so a forged Host
 * header cannot make the server send requests elsewhere.
 */
export function originFor(request: Request): string {
  const c = config();
  if (c.publicBaseUrl) return c.publicBaseUrl.replace(/\/+$/, "");
  const u = new URL(request.url);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const allowed = host === "localhost" || isLoopbackAddress(host) || u.host === new URL(c.baseUrl).host;
  if (!allowed) throw new SiteError(400, "This server only runs the demo for its own address. Set KOVO_PUBLIC_BASE_URL.");
  return u.origin;
}

export function flowUrlsFor(origin: string): FlowUrls {
  const c = config();
  return {
    alphaUrl: c.alphaUrl ?? `${origin}/api/v1/alpha`,
    bep322Url: c.bep322Url ?? `${origin}/api/v1/bep322`,
    rpcUrl: c.bscRpcUrl,
    testnetRpcUrl: c.bscTestnetRpcUrl,
    ipEchoUrl: c.ipEchoUrl,
    tradeChain: c.chain,
  };
}

/** Resolves the transport once; re-checks after 20 s when it is not usable, after 5 min otherwise. */
export async function transportStatus(force = false): Promise<ResolvedTransport> {
  const c = config();
  const key = `${c.transport}|${c.nymSocks5Url}|${c.requireLiveNym}|${c.ipEchoUrl}`;
  const now = Date.now();
  const cur = state.resolved;
  const fresh = cur && cur.key === key && now - cur.at < (cur.r.status.usable ? 300_000 : 20_000);
  if (cur && fresh && !force) return cur.r;
  const r = await resolveTransport({
    selection: c.transport,
    socks5Url: c.nymSocks5Url,
    requireLiveNym: c.requireLiveNym,
    ipEchoUrl: c.ipEchoUrl,
    harness: cur?.r.harness ?? (c.transport === "harness" ? new LocalMixnetHarness({ latencyMs: c.harnessLatencyMs }) : undefined),
  });
  state.resolved = { r, at: now, key };
  return r;
}

export function publicStatus(s: TransportStatus) {
  return {
    state: s.state,
    label: s.label,
    usable: s.usable,
    claimsNymExit: s.claimsNymExit,
    detail: s.detail,
    directIp: s.directIp,
    exitIp: s.exitIp,
  };
}

// ---------- Demo snapshot (what the page shows) ----------

export interface SideView {
  ok: { paidData: boolean; rpc: boolean; swap: boolean };
  refused: boolean;
  error: string | null;
  wallet: string;
  seller: { payer: string | null; callerIp: string | null; resourceUrl: string | null; description: string | null; reason: string | null; headers: string[]; authorizationFields: string[] } | null;
  swapSigner: string | null;
  egressIp: string | null;
  blockNumber: number | null;
  /** The trade: a signed dry run, or broadcast on BSC Testnet with its mined transactions. */
  trade?: { broadcast: boolean; chainId: number; note: string; txs: { label: string; txHash: string; explorerUrl: string }[] } | null;
  /** The x402 payment: signed only, or settled on BSC Testnet with its mined transaction. */
  payment?: { settled: boolean; note: string; txHash: string | null; explorerUrl: string | null } | null;
}

export interface DemoSnapshot {
  ranAt: string;
  transport: ReturnType<typeof publicStatus>;
  mockChainData: boolean;
  identity: string;
  session: ReturnType<typeof publicSession>;
  direct: SideView;
  kovo: SideView;
  changes: ComparisonRow[];
  /** Live BSC Testnet transactions: whether they are on, and whether this run used them. */
  liveTx?: { enabled: boolean; usedThisRun: boolean; notice: string | null };
}

function side(run: FlowRun): SideView {
  const paid = run.outcomes["paid-data"];
  const obs = paid.data?.sellerObserved ?? null;
  const refused = (["paid-data", "rpc", "swap"] as const).some((f) => run.outcomes[f].refused);
  const firstError = (["paid-data", "rpc", "swap"] as const).map((f) => run.outcomes[f].error).find(Boolean) ?? null;
  return {
    ok: { paidData: paid.ok, rpc: run.outcomes.rpc.ok, swap: run.outcomes.swap.ok },
    refused,
    error: firstError,
    wallet: run.walletUsed,
    seller: obs
      ? {
          payer: obs.payer,
          callerIp: obs.callerIp,
          resourceUrl: obs.resourceUrl,
          description: obs.description,
          reason: obs.reason,
          headers: Object.keys(obs.identifyingHeaders).sort(),
          authorizationFields: obs.authorizationFields,
        }
      : null,
    swapSigner: run.outcomes.swap.data?.signedTx.recoveredSigner ?? null,
    egressIp: run.outcomes.rpc.egressIp ?? run.outcomes["paid-data"].egressIp,
    blockNumber: run.outcomes.rpc.data?.mainnet.blockNumber ?? null,
    trade: (() => {
      const d = run.outcomes.swap.data;
      if (!d) return null;
      // In the order they were mined: top-up, announce, the x402 payment (when settled), the swap.
      const settlement = run.outcomes["paid-data"].data?.settlement ?? null;
      const txs = d.live ? [d.live.topUp, d.live.announce, settlement, d.live.swap].filter((t): t is NonNullable<typeof t> => !!t).map((t) => ({ label: t.label, txHash: t.txHash, explorerUrl: t.explorerUrl })) : [];
      return { broadcast: d.broadcast, chainId: d.chainId, note: d.note, txs };
    })(),
    payment: (() => {
      const p = run.outcomes["paid-data"].data;
      if (!p) return null;
      const settled = !!p.settlement && p.receiptVerified;
      return { settled, note: settled ? "Settled on BSC Testnet and mined." : "Payments are signed but not settled.", txHash: p.settlement?.txHash ?? null, explorerUrl: p.settlement?.explorerUrl ?? null };
    })(),
  };
}

/** Seconds between live testnet runs started from the website. KOVO_LIVE_TX_COOLDOWN_SECONDS, default 60. */
function liveCooldownMs(): number {
  const v = Number(process.env.KOVO_LIVE_TX_COOLDOWN_SECONDS ?? 60);
  return Number.isFinite(v) && v >= 0 ? v * 1000 : 60_000;
}

/** Whether this run may broadcast: live configured, asked for, and outside the cooldown. */
function liveDecision(requested: boolean): { live: FlowLiveTx | undefined; notice: string | null } {
  const c = config();
  if (!c.liveTx || !requested) return { live: undefined, notice: null };
  const wait = (state.lastLiveAt ?? 0) + liveCooldownMs() - Date.now();
  if (wait > 0) return { live: undefined, notice: `A live BSC Testnet run started less than ${Math.round(liveCooldownMs() / 1000)} s ago, so this run is a signed dry run. Try again in ${Math.ceil(wait / 1000)} s.` };
  const sponsor = loadTestnetSponsor();
  if (!sponsor) return { live: undefined, notice: "Live transactions are on, but no testnet sponsor is configured, so this run is a signed dry run." };
  state.lastLiveAt = Date.now();
  return { live: { sponsor: sponsor.account, topUpWei: c.testnetTopUpWei, tx: { pollMs: c.txPollMs } }, notice: null };
}

async function freshRun(origin: string, opts: { live?: boolean } = {}): Promise<DemoSnapshot> {
  const r = await transportStatus();
  const decision = liveDecision(opts.live === true);
  const direct = new KovoTransport({ mode: "direct", status: {} as TransportStatus, ledger: new EgressLedger() });
  const kovo = new KovoTransport({ mode: "kovo", status: r.status, ledger: new EgressLedger() });
  let session: KovoSession | null = null;
  const cmp = await runComparison({
    identity: identity(),
    direct,
    kovo,
    urls: flowUrlsFor(origin),
    onSession: (s) => {
      if (s.mode === "kovo") session = s;
    },
    swapParams: { amountInWei: config().swapAmountWei },
    ...(decision.live ? { live: decision.live } : {}),
    ...(decision.live && config().x402SettlementAddress ? { x402Settlement: config().x402SettlementAddress } : {}),
  });
  return {
    ranAt: new Date().toISOString(),
    transport: publicStatus(r.status),
    mockChainData: direct.ledger.mockChainResponses + kovo.ledger.mockChainResponses > 0,
    identity: identity().address,
    session: publicSession(session!),
    direct: side(cmp.direct),
    kovo: side(cmp.kovo),
    changes: cmp.changes,
    liveTx: { enabled: config().liveTx, usedThisRun: !!decision.live, notice: decision.notice },
  };
}

/** Runs the three tasks without and with Kovo. Concurrent callers share one run. */
export async function runDemo(origin: string, opts: { fresh?: boolean; live?: boolean } = {}): Promise<DemoSnapshot> {
  if (!opts.fresh && state.latest && Date.now() - state.latest.at < 600_000) return state.latest.snapshot;
  if (state.running) return state.running;
  // Only an explicit run (POST, "Run the demo") may broadcast; the page-load GET never does.
  state.running = freshRun(origin, { live: opts.fresh === true && opts.live === true })
    .then((snapshot) => {
      state.latest = { snapshot, at: Date.now() };
      return snapshot;
    })
    .finally(() => {
      state.running = undefined;
    });
  return state.running;
}

/** One mode only (for API callers that want just Direct or just Kovo). */
export async function runMode(origin: string, mode: "direct" | "kovo") {
  const r = mode === "kovo" ? await transportStatus() : null;
  const t = new KovoTransport({ mode, status: (r?.status ?? {}) as TransportStatus, ledger: new EgressLedger() });
  const run = await runThreeFlows({ transport: t, session: createSession({ mode, identity: identity() }), urls: flowUrlsFor(origin) });
  return { mode, transport: r ? publicStatus(r.status) : { state: "direct", label: "Direct (no proxy)" }, mockChainData: t.ledger.mockChainResponses > 0, run: side(run), session: run.session };
}

export async function lostConnection(origin: string): Promise<KillSwitchResult> {
  return runFailClosedKillSwitch(killSwitchFlows(flowUrlsFor(origin)), { ipEchoUrl: config().ipEchoUrl });
}

export interface ReportResult { report: ProofReport; markdown: string; json: string; fileBase: string }

/** A report runs in the background; the page polls for it, so short request limits do not matter. */
export interface ReportJob {
  id: string;
  status: "running" | "done" | "error";
  progress: string;
  samples: number;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  result: ReportResult | null;
}

const JOB_TTL_MS = 30 * 60_000;
function jobs(): Map<string, ReportJob> {
  const m = (state.jobs ??= new Map());
  const now = Date.now();
  for (const [id, j] of m) if (j.status !== "running" && now - Date.parse(j.finishedAt ?? j.startedAt) > JOB_TTL_MS) m.delete(id);
  return m;
}

/**
 * Starts a report in the background and returns at once. Only one report runs at a time: if one
 * is running, its job is returned. Refuses up front (HTTP 503) when Kovo would stop every request.
 */
export async function startReport(origin: string, samples = 3): Promise<ReportJob> {
  const running = [...jobs().values()].find((j) => j.status === "running");
  if (running) return running;
  const r = await transportStatus();
  if (!r.status.usable) throw new SiteError(503, `Kovo stopped every request (${r.status.label}), so there is nothing to report yet.`);
  const job: ReportJob = {
    id: `rpt_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    status: "running",
    progress: "Starting…",
    samples,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    error: null,
    result: null,
  };
  jobs().set(job.id, job);
  void (async () => {
    try {
      const report = await runProofHarness({
        identity: identity(),
        direct: new KovoTransport({ mode: "direct", status: {} as TransportStatus, ledger: new EgressLedger() }),
        kovo: new KovoTransport({ mode: "kovo", status: r.status, ledger: new EgressLedger() }),
        urls: flowUrlsFor(origin),
        samples,
        harnessConnects: r.harness?.connects ?? null,
        onProgress: (m) => (job.progress = m),
      });
      const fileBase = `kovo-proof-${report.transport.state}-${report.generatedAt.replace(/[:.]/g, "-")}`;
      job.result = { report, markdown: renderProofMarkdown(report), json: reportToJson(report), fileBase };
      job.status = "done";
      job.progress = "Report written.";
    } catch (e) {
      job.status = "error";
      job.error = (e as Error).name === "KovoFailClosedError" ? (e as Error).message : "The report could not be written.";
    } finally {
      job.finishedAt = new Date().toISOString();
    }
  })();
  return job;
}

export function getJob(id: string): ReportJob | undefined {
  return jobs().get(id);
}

/** Job status for polling; the report itself is included once it is done. */
export function jobView(j: ReportJob) {
  return { id: j.id, status: j.status, progress: j.progress, samples: j.samples, startedAt: j.startedAt, finishedAt: j.finishedAt, error: j.error, result: j.result };
}

export function identityView() {
  const id = identity();
  return publicIdentity(id);
}

/** Converts thrown errors into JSON responses; never leaks stack traces. */
export function errorResponse(e: unknown): Response {
  if (e instanceof SiteError) return Response.json({ error: e.message }, { status: e.status });
  const err = e as Error;
  return Response.json({ error: err.name === "KovoFailClosedError" ? err.message : "Something went wrong running the demo.", name: err.name }, { status: err.name === "KovoFailClosedError" ? 503 : 500 });
}
