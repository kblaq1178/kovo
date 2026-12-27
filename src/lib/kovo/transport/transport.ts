/**
 * Kovo transport: every Kovo-mode request leaves through a socks5h:// proxy or not at all.
 *
 * Selection is explicit and never changes on its own:
 *   - "nym" (default): the configured nym-socks5-client. Usable only once live Nym is
 *     proven (the exit IP measured through it differs from the direct IP). If the proxy
 *     is down, or the exit IP is not proven, every Kovo-mode request is refused. Kovo
 *     never switches to the harness or to a direct connection.
 *   - "harness": the Local Mixnet Proxy Harness, only when explicitly chosen
 *     (KOVO_TRANSPORT=harness). Refused when KOVO_REQUIRE_LIVE_NYM=1.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { SocksProxyAgent } from "socks-proxy-agent";
import { KovoFailClosedError, type FailClosedReason } from "./errors";
import { LocalMixnetHarness } from "./harness";
import { rawRequest, type HttpRequestInit, type HttpResponse } from "./http";
import { probeSocks5 } from "./probe";
import { parseSocks5hUrl } from "./socks-url";
import { normalizeIp } from "../scrub";

export type FlowName = "paid-data" | "rpc" | "swap";
export type TransportSelection = "nym" | "harness";
export type TransportState = "live-nym" | "harness" | "nym-not-verified" | "unreachable";
export type Route = "mixnet" | "harness" | "clearnet";
export type ClearnetException = "direct-ip-baseline";

export const TRANSPORT_LABELS: Record<TransportState, string> = {
  "live-nym": "Live Nym Mixnet",
  harness: "Local Mixnet Proxy Harness",
  "nym-not-verified": "Nym not verified: requests stopped",
  unreachable: "SOCKS5 unreachable: requests stopped",
};

export interface TransportStatus {
  selection: TransportSelection;
  state: TransportState;
  label: string;
  /** False means every Kovo-mode request is refused (fail closed). */
  usable: boolean;
  failClosedReason?: FailClosedReason;
  socks5Url: string;
  remoteDns: true;
  directIp: string | null;
  exitIp: string | null;
  ipsDiffer: boolean | null;
  /** True only for proven live Nym. The harness never claims a Nym exit IP. */
  claimsNymExit: boolean;
  detail: string;
  checkedAt: string;
}

export interface EgressRecord {
  at: string;
  flow: FlowName | null;
  purpose: string;
  destinationHost: string;
  route: Route;
  exception?: ClearnetException;
  ok: boolean;
  status?: number;
  durationMs?: number;
  error?: string;
  /** Direct requests only: how many times a failed name lookup was retried. */
  dnsRetries?: number;
}

/** Counts every request and every attempted leak. The two leak counters must stay at 0. */
export class EgressLedger {
  readonly records: EgressRecord[] = [];
  directEgressAttemptsInKovoMode = 0;
  localDnsQueriesInKovoMode = 0;
  refused = 0;
  /** JSON-RPC responses that identified themselves as mock chain data (x-kovo-mock-chain). */
  mockChainResponses = 0;
  /** DNS-failure retries in the direct comparison (never in Kovo mode). */
  directDnsRetries = 0;
}

/** At most this many retries per direct request, and only when the name lookup failed. */
export const DIRECT_DNS_RETRIES = 2;

interface EgressScope {
  mode: "kovo";
  ledger: EgressLedger;
}
const scope = new AsyncLocalStorage<EgressScope>();

/** The only function in Kovo that sends a request without a proxy. */
async function directRequest(
  url: string,
  init: HttpRequestInit,
  ledger: EgressLedger,
  meta: { flow?: FlowName; purpose: string; exception?: ClearnetException },
): Promise<HttpResponse> {
  const active = scope.getStore();
  if (active && !meta.exception) {
    // Something tried to go direct while a Kovo-mode request was in progress: count it, refuse it.
    active.ledger.directEgressAttemptsInKovoMode += 1;
    active.ledger.refused += 1;
    throw new KovoFailClosedError("direct-egress-blocked", "Kovo mode refused a direct (unproxied) request", {
      destination: new URL(url).host,
    });
  }
  const rec: EgressRecord = {
    at: new Date().toISOString(),
    flow: meta.flow ?? null,
    purpose: meta.purpose,
    destinationHost: new URL(url).host,
    route: "clearnet",
    ...(meta.exception ? { exception: meta.exception } : {}),
    ok: false,
  };
  ledger.records.push(rec);
  try {
    // Direct comparison only: a limited, recorded retry when the name lookup itself fails
    // (ENOTFOUND / EAI_AGAIN). Kovo-mode requests never come through here.
    let res: HttpResponse | undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        res = await rawRequest(url, init, {});
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if ((code !== "ENOTFOUND" && code !== "EAI_AGAIN") || attempt >= DIRECT_DNS_RETRIES) throw e;
        rec.dnsRetries = (rec.dnsRetries ?? 0) + 1;
        ledger.directDnsRetries += 1;
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      }
    }
    rec.ok = true;
    rec.status = res.status;
    rec.durationMs = res.durationMs;
    return res;
  } catch (e) {
    rec.error = (e as Error).message;
    throw e;
  }
}

function dnsTrap(ledger: EgressLedger) {
  return (hostname: string, _opts: unknown, cb: (...args: unknown[]) => void) => {
    ledger.localDnsQueriesInKovoMode += 1;
    const err = new KovoFailClosedError("direct-egress-blocked", `Kovo mode refused a local DNS lookup for ${hostname}`);
    process.nextTick(() => cb(err));
  };
}

export interface KovoTransportOptions {
  mode: "direct" | "kovo";
  status: TransportStatus;
  ledger?: EgressLedger;
  /** Per-request reachability check; defaults to a real SOCKS5 greeting. */
  probe?: (host: string, port: number) => Promise<{ reachable: boolean; error?: string }>;
}

export class KovoTransport {
  readonly mode: "direct" | "kovo";
  readonly status: TransportStatus;
  readonly ledger: EgressLedger;
  private probe: NonNullable<KovoTransportOptions["probe"]>;

  constructor(opts: KovoTransportOptions) {
    this.mode = opts.mode;
    this.status = opts.status;
    this.ledger = opts.ledger ?? new EgressLedger();
    this.probe = opts.probe ?? ((h, p) => probeSocks5(h, p));
  }

  get route(): Route {
    if (this.mode === "direct") return "clearnet";
    return this.status.state === "harness" ? "harness" : "mixnet";
  }

  /** Runs `fn` with the Kovo-mode guard active: any direct request inside it is counted and refused. */
  guard<T>(fn: () => Promise<T>): Promise<T> {
    if (this.mode !== "kovo") return fn();
    return scope.run({ mode: "kovo", ledger: this.ledger }, fn);
  }

  /** Throws KovoFailClosedError unless a Kovo-mode request may be sent right now. */
  async assertUsable(destination?: string): Promise<void> {
    if (this.mode !== "kovo") return;
    const s = this.status;
    if (!s.usable) {
      this.ledger.refused += 1;
      throw new KovoFailClosedError(s.failClosedReason ?? "proxy-unreachable", `Kovo stopped the request: ${s.detail}`, {
        socks5Url: s.socks5Url,
        destination,
      });
    }
    const { host, port } = parseSocks5hUrl(s.socks5Url);
    const p = await this.probe(host, port);
    if (!p.reachable) {
      this.ledger.refused += 1;
      throw new KovoFailClosedError(
        "proxy-unreachable",
        `Kovo stopped the request: the SOCKS5 proxy at ${s.socks5Url} is not answering (${p.error ?? "no reply"}). It was not sent directly.`,
        { socks5Url: s.socks5Url, destination, cause: p.error },
      );
    }
  }

  async request(
    url: string,
    init: HttpRequestInit = {},
    meta: { flow?: FlowName; purpose?: string } = {},
  ): Promise<HttpResponse> {
    const purpose = meta.purpose ?? "request";
    if (this.mode === "direct") return directRequest(url, init, this.ledger, { flow: meta.flow, purpose });

    return this.guard(async () => {
      const destinationHost = new URL(url).host;
      await this.assertUsable(destinationHost);
      const rec: EgressRecord = {
        at: new Date().toISOString(),
        flow: meta.flow ?? null,
        purpose,
        destinationHost,
        route: this.route,
        ok: false,
      };
      this.ledger.records.push(rec);
      const agent = new SocksProxyAgent(this.status.socks5Url, { timeout: init.timeoutMs ?? 60_000 });
      try {
        const res = await rawRequest(url, init, { agent, lookup: dnsTrap(this.ledger) });
        rec.ok = true;
        rec.status = res.status;
        rec.durationMs = res.durationMs;
        return res;
      } catch (e) {
        rec.error = (e as Error).message;
        this.ledger.refused += 1;
        if (e instanceof KovoFailClosedError) throw e;
        // The proxy hop failed mid-request. Never retry directly or via another proxy.
        throw new KovoFailClosedError(
          "in-flight-failure",
          `Kovo stopped the request: the proxied connection to ${destinationHost} failed (${(e as Error).message}). It was not retried directly.`,
          { socks5Url: this.status.socks5Url, destination: destinationHost, cause: (e as Error).message },
        );
      } finally {
        agent.destroy();
      }
    });
  }
}

/** Parses an echo response: JSON {"ip": "..."} or a bare IP. */
export function parseEchoIp(body: string): string {
  const t = body.trim();
  try {
    const j = JSON.parse(t) as { ip?: unknown; origin?: unknown };
    const v = j.ip ?? j.origin;
    if (typeof v === "string" && v) return normalizeIp(v.split(",")[0]!.trim());
  } catch {
    /* plain text */
  }
  if (/^[0-9a-fA-F:.]+$/.test(t)) return normalizeIp(t);
  throw new Error(`Echo service returned no IP: ${t.slice(0, 80)}`);
}

/** Direct IP baseline. A declared clearnet exception, never used to carry agent traffic. */
export async function measureDirectIp(echoUrl: string, ledger: EgressLedger, timeoutMs = 10_000): Promise<string> {
  const res = await directRequest(echoUrl, { timeoutMs }, ledger, {
    purpose: "direct IP baseline",
    exception: "direct-ip-baseline",
  });
  return parseEchoIp(res.body);
}

/** Exit IP as seen through a transport. Use once per flow, through that flow's transport. */
export async function measureEgressIp(
  t: KovoTransport,
  echoUrl: string,
  flow?: FlowName,
  timeoutMs = 45_000,
): Promise<string> {
  const res = await t.request(echoUrl, { timeoutMs }, { flow, purpose: "egress IP check" });
  return parseEchoIp(res.body);
}

export interface ResolveTransportOptions {
  selection: TransportSelection;
  socks5Url: string;
  requireLiveNym: boolean;
  ipEchoUrl: string;
  /** For selection "harness": an existing harness to reuse; otherwise one is started. */
  harness?: LocalMixnetHarness;
  ledger?: EgressLedger;
  /** Override IP measurement (tests). Must return null on failure. */
  ipProbe?: {
    direct(): Promise<string | null>;
    viaProxy(socks5Url: string): Promise<string | null>;
  };
  probe?: KovoTransportOptions["probe"];
}

export interface ResolvedTransport {
  status: TransportStatus;
  harness: LocalMixnetHarness | null;
  ledger: EgressLedger;
}

/** Works out the transport state. Never chooses a different transport than the one selected. */
export async function resolveTransport(opts: ResolveTransportOptions): Promise<ResolvedTransport> {
  const ledger = opts.ledger ?? new EgressLedger();
  const checkedAt = () => new Date().toISOString();
  const probe = opts.probe ?? ((h: string, p: number) => probeSocks5(h, p));

  const ipProbe = opts.ipProbe ?? {
    direct: () => measureDirectIp(opts.ipEchoUrl, ledger).catch(() => null),
    viaProxy: async (socks5Url: string) => {
      const t = new KovoTransport({
        mode: "kovo",
        ledger,
        probe,
        // Internal verification hop only: used once to measure the exit IP before the state is known.
        status: {
          ...baseStatus(socks5Url),
          state: "nym-not-verified",
          label: "verifying exit IP",
          detail: "verifying",
          usable: true,
        },
      });
      return measureEgressIp(t, opts.ipEchoUrl).catch(() => null);
    },
  };

  function baseStatus(socks5Url: string) {
    return {
      selection: opts.selection,
      socks5Url,
      remoteDns: true as const,
      directIp: null,
      exitIp: null,
      ipsDiffer: null,
      claimsNymExit: false,
      checkedAt: checkedAt(),
    };
  }

  if (opts.selection === "harness") {
    const harness = opts.harness ?? new LocalMixnetHarness();
    const url = await harness.start();
    const status: TransportStatus = {
      ...baseStatus(url),
      state: "harness",
      label: TRANSPORT_LABELS.harness,
      usable: !opts.requireLiveNym,
      ...(opts.requireLiveNym ? { failClosedReason: "live-nym-required" as const } : {}),
      detail: opts.requireLiveNym
        ? "KOVO_REQUIRE_LIVE_NYM=1 and the transport is the Local Mixnet Proxy Harness, so Kovo-mode requests are refused."
        : "Local Mixnet Proxy Harness: a real local SOCKS5 hop with simulated mixnet latency. It is not Nym and does not hide your IP address.",
    };
    return { status, harness, ledger };
  }

  // selection === "nym"
  const { url, host, port } = parseSocks5hUrl(opts.socks5Url);
  const reach = await probe(host, port);
  if (!reach.reachable) {
    return {
      harness: null,
      ledger,
      status: {
        ...baseStatus(url),
        state: "unreachable",
        label: TRANSPORT_LABELS.unreachable,
        usable: false,
        failClosedReason: "proxy-unreachable",
        detail: `No SOCKS5 proxy answers at ${url} (${reach.error ?? "no reply"}). Start nym-socks5-client; Kovo will not send requests until it is running.`,
      },
    };
  }

  const [directIp, exitIp] = await Promise.all([ipProbe.direct(), ipProbe.viaProxy(url)]);
  const ipsDiffer = directIp !== null && exitIp !== null ? directIp !== exitIp : null;
  if (ipsDiffer === true) {
    return {
      harness: null,
      ledger,
      status: {
        ...baseStatus(url),
        state: "live-nym",
        label: TRANSPORT_LABELS["live-nym"],
        usable: true,
        directIp,
        exitIp,
        ipsDiffer,
        claimsNymExit: true,
        detail: `Live Nym Mixnet: services see ${exitIp} instead of ${directIp}.`,
      },
    };
  }
  const why =
    directIp === null
      ? "the direct IP baseline could not be measured"
      : exitIp === null
        ? "no exit IP could be measured through the proxy"
        : `the exit IP through the proxy (${exitIp}) is the same as the direct IP`;
  return {
    harness: null,
    ledger,
    status: {
      ...baseStatus(url),
      state: "nym-not-verified",
      label: TRANSPORT_LABELS["nym-not-verified"],
      usable: false,
      failClosedReason: "nym-not-verified",
      directIp,
      exitIp,
      ipsDiffer,
      detail: `A SOCKS5 proxy answers at ${url}, but live Nym is not proven: ${why}. Kovo will not send requests through it.`,
    },
  };
}
