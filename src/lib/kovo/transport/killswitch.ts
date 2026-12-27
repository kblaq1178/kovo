/**
 * Lost-connection test (kill switch). In an isolated scope (its own ledger and transport,
 * nothing global is changed) Kovo is pointed at a closed SOCKS5 port and every flow is run.
 * Expected: every flow refused with KovoFailClosedError, zero direct fallbacks.
 */
import { KovoFailClosedError } from "./errors.js";
import { probeSocks5 } from "./probe.js";
import { parseSocks5hUrl } from "./socks-url.js";
import { EgressLedger, KovoTransport, resolveTransport, type FlowName } from "./transport.js";

export const CLOSED_SOCKS5_URL = "socks5h://127.0.0.1:1";

export interface KillSwitchFlow {
  flow: FlowName;
  description: string;
  run(t: KovoTransport): Promise<unknown>;
}

export interface KillSwitchFlowResult {
  flow: FlowName;
  description: string;
  refused: boolean;
  errorName: string | null;
  failClosedReason: string | null;
  message: string | null;
  directFallback: boolean;
}

export interface KillSwitchResult {
  closedEndpoint: string;
  endpointReachable: boolean;
  results: KillSwitchFlowResult[];
  refusedCount: number;
  flowCount: number;
  directFallbacks: number;
  localDnsQueries: number;
  passed: boolean;
  summary: string;
  ranAt: string;
}

export async function runFailClosedKillSwitch(
  flows: KillSwitchFlow[],
  opts: { closedSocks5Url?: string; ipEchoUrl?: string } = {},
): Promise<KillSwitchResult> {
  const closed = opts.closedSocks5Url ?? CLOSED_SOCKS5_URL;
  const { host, port } = parseSocks5hUrl(closed);
  const endpointReachable = (await probeSocks5(host, port, 1500)).reachable;

  const ledger = new EgressLedger();
  const { status } = await resolveTransport({
    selection: "nym",
    socks5Url: closed,
    requireLiveNym: true,
    ipEchoUrl: opts.ipEchoUrl ?? "https://api.ipify.org?format=json",
    ledger,
  });
  const transport = new KovoTransport({ mode: "kovo", status, ledger });

  const results: KillSwitchFlowResult[] = [];
  for (const f of flows) {
    const directBefore = ledger.directEgressAttemptsInKovoMode;
    const clearnetBefore = ledger.records.filter((r) => r.route === "clearnet" && !r.exception).length;
    let err: unknown = null;
    try {
      await transport.guard(() => f.run(transport));
    } catch (e) {
      err = e;
    }
    const clearnetAfter = ledger.records.filter((r) => r.route === "clearnet" && !r.exception).length;
    const refused = err instanceof KovoFailClosedError;
    results.push({
      flow: f.flow,
      description: f.description,
      refused,
      errorName: err instanceof Error ? err.name : null,
      failClosedReason: err instanceof KovoFailClosedError ? err.reason : null,
      message: err instanceof Error ? err.message : null,
      directFallback: ledger.directEgressAttemptsInKovoMode > directBefore || clearnetAfter > clearnetBefore,
    });
  }

  const refusedCount = results.filter((r) => r.refused).length;
  const directFallbacks = results.filter((r) => r.directFallback).length;
  const passed = !endpointReachable && refusedCount === flows.length && directFallbacks === 0;
  return {
    closedEndpoint: closed,
    endpointReachable,
    results,
    refusedCount,
    flowCount: flows.length,
    directFallbacks,
    localDnsQueries: ledger.localDnsQueriesInKovoMode,
    passed,
    summary: `${refusedCount}/${flows.length} refused · ${directFallbacks} direct fallbacks`,
    ranAt: new Date().toISOString(),
  };
}

/**
 * Transport-level versions of the three flows: the first outbound request each flow makes.
 * Milestone 3 replaces these with the full flows (402 handshake, RPC reads, signed swap).
 */
export function transportProbeFlows(urls: { alphaUrl: string; rpcUrl: string; bep322Url: string }): KillSwitchFlow[] {
  return [
    {
      flow: "paid-data",
      description: "Paid data: GET the x402/B402 seller",
      run: (t) => t.request(urls.alphaUrl, { timeoutMs: 10_000 }, { flow: "paid-data", purpose: "paid data request" }),
    },
    {
      flow: "rpc",
      description: "BSC JSON-RPC: eth_blockNumber",
      run: (t) =>
        t.request(
          urls.rpcUrl,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }),
            timeoutMs: 10_000,
          },
          { flow: "rpc", purpose: "chain read" },
        ),
    },
    {
      flow: "swap",
      description: "Trade: eth_sendPrivateTransaction to the BEP-322 endpoint",
      run: (t) =>
        t.request(
          urls.bep322Url,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendPrivateTransaction", params: [{ tx: "0x" }] }),
            timeoutMs: 10_000,
          },
          { flow: "swap", purpose: "private trade submission" },
        ),
    },
  ];
}
