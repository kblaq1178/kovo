/**
 * Preflight: before a long proof run, check every destination once directly and once through
 * Kovo. A failure through Kovo stops the run before it starts (for example a Nym exit that does
 * not allow the testnet RPC port). Kovo-mode checks have no fallback; direct checks use the same
 * limited, recorded DNS retry as the direct comparison.
 */
import type { FlowUrls } from "./flows";
import { KovoTransport, parseEchoIp, type EgressLedger } from "./transport";

export interface PreflightCheck {
  route: "direct" | "kovo";
  name: string;
  required: boolean;
  ok: boolean;
  detail: string;
}

export interface PreflightResult {
  ok: boolean;
  checks: PreflightCheck[];
  ipv6: { direct: boolean; kovo: boolean };
  directDnsRetries: number;
}

const json = (b: string) => { try { return JSON.parse(b) as Record<string, unknown>; } catch { return null; } };

async function runChecks(t: KovoTransport, urls: FlowUrls): Promise<PreflightCheck[]> {
  const route = t.mode;
  const one = async (name: string, required: boolean, fn: () => Promise<string>): Promise<PreflightCheck> => {
    try {
      return { route, name, required, ok: true, detail: await t.guard(fn) };
    } catch (e) {
      return { route, name, required, ok: false, detail: (e as Error).message.split("\n")[0]!.slice(0, 200) };
    }
  };
  const chainId = (url: string, want: number) => async () => {
    const r = await t.request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }), timeoutMs: 60_000 }, { purpose: "preflight" });
    const got = Number(BigInt(String(json(r.body)?.result ?? "0x0")));
    if (got !== want) throw new Error(`expected chain ID ${want}, got ${got || `HTTP ${r.status}`}`);
    return `chain ID ${got}`;
  };
  const checks: PreflightCheck[] = [];
  checks.push(await one("BSC mainnet RPC", true, chainId(urls.rpcUrl, 56)));
  checks.push(await one("BSC testnet RPC", true, chainId(urls.testnetRpcUrl, 97)));
  checks.push(await one("Demo seller (HTTP 402)", true, async () => {
    const r = await t.request(urls.alphaUrl, { timeoutMs: 60_000 }, { purpose: "preflight" });
    if (r.status !== 402) throw new Error(`expected HTTP 402, got ${r.status}`);
    return "HTTP 402 payment challenge";
  }));
  checks.push(await one("Trade simulator (dry run)", true, async () => {
    const r = await t.request(urls.bep322Url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendPrivateTransaction", params: [] }), timeoutMs: 60_000 }, { purpose: "preflight" });
    if (json(r.body)?.jsonrpc !== "2.0") throw new Error(`expected a JSON-RPC answer, got HTTP ${r.status}`);
    return "answers JSON-RPC";
  }));
  // Echo results are IP addresses: only "measured" is kept, never the address itself.
  checks.push(await one("IPv4 echo", true, async () => {
    parseEchoIp((await t.request(urls.ipEchoUrl, { timeoutMs: 60_000 }, { purpose: "preflight" })).body);
    return "measured";
  }));
  if (urls.ipEchoV6Url) {
    checks.push(await one("IPv6 echo (optional)", false, async () => {
      parseEchoIp((await t.request(urls.ipEchoV6Url!, { timeoutMs: 60_000 }, { purpose: "preflight" })).body);
      return "measured";
    }));
  }
  return checks;
}

export async function preflight(opts: { urls: FlowUrls; direct: KovoTransport; kovo: KovoTransport }): Promise<PreflightResult> {
  const checks = [...(await runChecks(opts.direct, opts.urls)), ...(await runChecks(opts.kovo, opts.urls))];
  const v6 = (route: string) => checks.some((c) => c.route === route && c.name.startsWith("IPv6") && c.ok);
  return {
    ok: checks.every((c) => c.ok || !c.required),
    checks,
    ipv6: { direct: v6("direct"), kovo: v6("kovo") },
    directDnsRetries: (opts.direct.ledger as EgressLedger).directDnsRetries,
  };
}
