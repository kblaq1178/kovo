/**
 * Kovo SDK: protect an agent's paid data calls, chain reads and trades.
 *
 *   const kovo = createKovoClient({ socks5Url: "socks5h://127.0.0.1:1080", mode: "kovo" });
 *   await kovo.deriveStealthWallet("agent-session");
 *   await kovo.fetchPaidAlpha(process.env.KOVO_ALPHA_URL!);
 *   await kovo.rpc("eth_blockNumber");
 *   await kovo.submitPrivateSwap({ amountInWei: 10n ** 15n });
 *   await kovo.close();
 *
 * In "kovo" mode every request leaves through the selected transport (live Nym by default)
 * or not at all: if Nym is down or not verified, methods throw KovoFailClosedError.
 * Private keys are never returned.
 */
import { loadConfig } from "../lib/kovo/config";
import { loadOrCreateIdentity, publicIdentity, type IdentityWallet } from "../lib/kovo/crypto/identity";
import { startDemoServer, type DemoServer } from "../lib/kovo/demo-server";
import {
  assertReachableByExit,
  flowUrlsFromConfig,
  killSwitchFlows,
  runComparison,
  runIdentityCheck,
  swapFlow,
  type FlowUrls,
} from "../lib/kovo/flows";
import { runPaidDataFlow } from "../lib/kovo/paid-data";
import { preflight as runPreflight, type PreflightResult } from "../lib/kovo/preflight";
import { runProofHarness as runProof, type ProofReport } from "../lib/kovo/proof";
import { writeProofReport } from "../lib/kovo/proof-render";
import { rpcCall } from "../lib/kovo/rpc";
import { outboundHeaders } from "../lib/kovo/scrub";
import { createSession, publicSession, type KovoMode, type KovoSession } from "../lib/kovo/session";
import type { SwapParams } from "../lib/kovo/swap";
import {
  EgressLedger,
  KovoTransport,
  LocalMixnetHarness,
  resolveTransport,
  runFailClosedKillSwitch as runKillSwitch,
  type ResolvedTransport,
  type TransportSelection,
  type TransportStatus,
} from "../lib/kovo/transport/index";
import { prepareCompliantFunding as simulateFunding } from "../privacy/privacy-pools";

export { KovoFailClosedError, KovoConfigError } from "../lib/kovo/transport/index";
export { writeProofReport };
export type { ProofReport, SwapParams, TransportStatus };

export interface KovoClientOptions {
  /** Nym SOCKS5 client. Must be socks5h://. Default NYM_SOCKS5_URL or socks5h://127.0.0.1:1080. */
  socks5Url?: string;
  /** BSC mainnet JSON-RPC. Default BSC_RPC_URL. */
  rpcUrl?: string;
  /** BSC testnet JSON-RPC. Default BSC_TESTNET_RPC_URL. */
  testnetRpcUrl?: string;
  /** BEP-322 private submission endpoint. Default KOVO_BEP322_URL, else the demo simulator. */
  bep322RpcUrl?: string;
  /** Paid-data seller. Default KOVO_ALPHA_URL, else the demo seller. */
  alphaUrl?: string;
  /** "kovo" (default) or "direct" (no protection; for comparison only). */
  mode?: KovoMode;
  /** "nym" (default) or "harness" (explicit Local Mixnet Proxy Harness). Default KOVO_TRANSPORT. */
  transport?: TransportSelection;
  /** Harness only: simulated per-connection latency [min, max] ms. Default KOVO_HARNESS_LATENCY_MS. */
  harnessLatencyMs?: [number, number];
  /** Refuse anything but proven live Nym. Default KOVO_REQUIRE_LIVE_NYM. */
  requireLiveNym?: boolean;
  /** Echo service for IP checks. Default IP_ECHO_URL. */
  ipEchoUrl?: string;
  /** "privacy-pools-simulated" adds the simulated funding receipt to comparisons and reports. */
  fundingMode?: "none" | "privacy-pools-simulated";
  /** Use this identity instead of the persisted one in KOVO_DATA_DIR. */
  identity?: IdentityWallet;
  /** Where the identity file lives. Default KOVO_DATA_DIR or data/. */
  dataDir?: string;
  /**
   * Start the local demo seller and BEP-322 simulator when no seller/endpoint is configured.
   * Default true. They listen on 127.0.0.1, which a remote Nym exit cannot reach.
   */
  startLocalDemo?: boolean;
}

export interface KovoClient {
  readonly mode: KovoMode;
  readonly identity: ReturnType<typeof publicIdentity>;
  status(opts?: { refresh?: boolean }): Promise<TransportStatus | DirectStatus>;
  deriveStealthWallet(sessionLabel?: string): ReturnType<typeof publicSession>;
  fetchPaidAlpha(url?: string, options?: { maxAmount?: bigint }): ReturnType<typeof runPaidDataFlow>;
  rpc<T = unknown>(method: string, params?: unknown[], options?: { chain?: "mainnet" | "testnet" }): Promise<T>;
  submitPrivateSwap(params?: SwapParams): ReturnType<typeof swapFlow>;
  /** Any HTTP(S) request through the selected transport, with identifying headers removed in Kovo mode. */
  forward(url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<ForwardResult>;
  identityCheck(): ReturnType<typeof runIdentityCheck>;
  runComparison(): ReturnType<typeof runComparison>;
  runFailClosedKillSwitch(): ReturnType<typeof runKillSwitch>;
  /** Checks every destination once directly and once through Kovo, before a long run. */
  preflight(): Promise<PreflightResult>;
  runProofHarness(opts?: { samples?: number; onProgress?: (m: string) => void; collectSecrets?: Uint8Array[] }): Promise<ProofReport>;
  prepareCompliantFunding(): ReturnType<typeof simulateFunding>;
  /** URLs the flows use (after the local demo starts, if it does). */
  urls(): Promise<FlowUrls>;
  close(): Promise<void>;
}

export interface ForwardResult {
  status: number;
  headers: Record<string, string>;
  body: string;
  removedHeaders: string[];
}

export interface DirectStatus {
  state: "direct";
  label: "Direct (no proxy)";
  usable: true;
  detail: string;
}

const DIRECT_STATUS: DirectStatus = {
  state: "direct",
  label: "Direct (no proxy)",
  usable: true,
  detail: "Direct mode: no protection. Requests go straight out from this machine, the public identity pays and signs, and payment details are sent.",
};

export function createKovoClient(options: KovoClientOptions = {}): KovoClient {
  const config = loadConfig();
  const mode: KovoMode = options.mode ?? "kovo";
  if (mode !== "kovo" && mode !== "direct") throw new Error(`mode must be "kovo" or "direct"`);
  const identity = options.identity ?? loadOrCreateIdentity(options.dataDir ?? config.dataDir);
  const selection = options.transport ?? config.transport;
  const socks5Url = options.socks5Url ?? config.nymSocks5Url;
  const requireLiveNym = options.requireLiveNym ?? config.requireLiveNym;
  const baseUrls = flowUrlsFromConfig({
    ...config,
    alphaUrl: options.alphaUrl ?? config.alphaUrl,
    bep322Url: options.bep322RpcUrl ?? config.bep322Url,
    bscRpcUrl: options.rpcUrl ?? config.bscRpcUrl,
    bscTestnetRpcUrl: options.testnetRpcUrl ?? config.bscTestnetRpcUrl,
    ipEchoUrl: options.ipEchoUrl ?? config.ipEchoUrl,
  });
  const needsDemo = !(options.alphaUrl ?? config.alphaUrl) || !(options.bep322RpcUrl ?? config.bep322Url);
  const demoAllowed = options.startLocalDemo ?? !config.publicBaseUrl;

  let resolved: Promise<ResolvedTransport> | null = null;
  let demo: Promise<DemoServer> | null = null;
  let session: KovoSession | null = null;
  const direct = new KovoTransport({ mode: "direct", status: {} as TransportStatus });
  let kovo: KovoTransport | null = null;

  async function urls(): Promise<FlowUrls> {
    if (!needsDemo || !demoAllowed) return baseUrls;
    demo ??= startDemoServer();
    const d = await demo;
    return {
      ...baseUrls,
      alphaUrl: (options.alphaUrl ?? config.alphaUrl) ?? `${d.baseUrl}/api/v1/alpha`,
      bep322Url: (options.bep322RpcUrl ?? config.bep322Url) ?? `${d.baseUrl}/api/v1/bep322`,
    };
  }

  async function resolveKovo(refresh = false): Promise<KovoTransport> {
    if (refresh || !resolved) {
      const old = resolved;
      resolved = resolveTransport({
        selection,
        socks5Url,
        requireLiveNym,
        ipEchoUrl: baseUrls.ipEchoUrl,
        harness: old
          ? ((await old.catch(() => null))?.harness ?? undefined)
          : selection === "harness"
            ? new LocalMixnetHarness({ latencyMs: options.harnessLatencyMs ?? config.harnessLatencyMs })
            : undefined,
      });
      kovo = null;
    }
    const r = await resolved;
    kovo ??= new KovoTransport({ mode: "kovo", status: r.status, ledger: r.ledger });
    return kovo;
  }

  const transportFor = async () => (mode === "kovo" ? resolveKovo() : direct);
  const currentSession = () => (session ??= createSession({ mode, identity }));

  return {
    mode,
    identity: publicIdentity(identity),

    async status(opts) {
      if (mode === "direct") return DIRECT_STATUS;
      return (await resolveKovo(opts?.refresh)).status;
    },

    deriveStealthWallet(sessionLabel) {
      session = createSession({ mode, identity, sessionLabel });
      return publicSession(session);
    },

    async fetchPaidAlpha(url, opts) {
      const t = await transportFor();
      const alphaUrl = url ?? (await urls()).alphaUrl;
      assertReachableByExit(t, alphaUrl);
      return t.guard(() => runPaidDataFlow({ transport: t, session: currentSession() }, { alphaUrl, maxAmount: opts?.maxAmount }));
    },

    async rpc<T>(method: string, params: unknown[] = [], opts?: { chain?: "mainnet" | "testnet" }) {
      const t = await transportFor();
      const url = opts?.chain === "testnet" ? baseUrls.testnetRpcUrl : baseUrls.rpcUrl;
      return t.guard(() =>
        rpcCall<T>({ transport: t, mode, agent: { identityAddress: identity.address }, flow: "rpc" }, url, method, params),
      );
    },

    async submitPrivateSwap(params) {
      const t = await transportFor();
      return t.guard(async () => swapFlow({ transport: t, session: currentSession(), urls: await urls(), swapParams: params }));
    },

    async forward(url, init = {}) {
      const t = await transportFor();
      const { headers, removed } = outboundHeaders(mode, { identityAddress: identity.address }, init.headers ?? {});
      const r = await t.guard(() =>
        t.request(url, { method: (init.method ?? "GET").toUpperCase(), headers, body: init.body }, { purpose: "forward" }),
      );
      return { status: r.status, headers: r.headers, body: r.body, removedHeaders: removed };
    },

    async identityCheck() {
      return runIdentityCheck({ transport: await transportFor(), identity, urls: baseUrls });
    },

    async runComparison() {
      return runComparison({ identity, direct, kovo: await resolveKovo(), urls: await urls() });
    },

    async runFailClosedKillSwitch() {
      return runKillSwitch(killSwitchFlows(await urls()), { ipEchoUrl: baseUrls.ipEchoUrl });
    },

    async preflight() {
      const k = await resolveKovo();
      return runPreflight({
        urls: await urls(),
        direct: new KovoTransport({ mode: "direct", status: {} as TransportStatus, ledger: new EgressLedger() }),
        kovo: new KovoTransport({ mode: "kovo", status: k.status, ledger: new EgressLedger() }),
      });
    },

    async runProofHarness(opts = {}) {
      const k = await resolveKovo();
      const r = await resolved!;
      return runProof({
        identity,
        direct,
        kovo: k,
        urls: await urls(),
        samples: opts.samples,
        harnessConnects: r.harness?.connects ?? null,
        privacyPools: options.fundingMode === "privacy-pools-simulated",
        onProgress: opts.onProgress,
        collectSecrets: opts.collectSecrets,
      });
    },

    prepareCompliantFunding() {
      return simulateFunding({ spendingAddress: currentSession().spendingAddress });
    },

    urls,

    async close() {
      const r = resolved ? await resolved.catch(() => null) : null;
      await r?.harness?.stop();
      if (demo) await (await demo).close();
      resolved = null;
      demo = null;
    },
  };
}
