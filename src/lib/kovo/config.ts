import path from "node:path";

/** Environment variables as plain strings (process.env, or a test map). */
export type EnvMap = Record<string, string | undefined>;

export interface KovoConfig {
  nymSocks5Url: string;
  /** "nym" (default) or "harness". Only an explicit "harness" ever selects the local test proxy. */
  transport: "nym" | "harness";
  /** Simulated per-connection latency of the Local Mixnet Proxy Harness, [min, max] ms. */
  harnessLatencyMs: [number, number];
  requireLiveNym: boolean;
  bscRpcUrl: string;
  bscTestnetRpcUrl: string;
  ipEchoUrl: string;
  /** IPv6-only echo service; empty disables the IPv6 check. */
  ipEchoV6Url?: string;
  publicBaseUrl?: string;
  alphaUrl?: string;
  bep322Url?: string;
  baseUrl: string;
  port: number;
  challengeMacKey?: string;
  bep322Live: boolean;
  /** Demo seller and simulator trust X-Forwarded-For (only behind a tunnel or hosting proxy). */
  trustProxy: boolean;
  bep322RpcUrl: string;
  dataDir: string;
}

function str(env: EnvMap, key: string): string | undefined {
  const v = env[key];
  return v === undefined || v.trim() === "" ? undefined : v.trim();
}

function flag(env: EnvMap, key: string): boolean {
  return str(env, key) === "1" || str(env, key)?.toLowerCase() === "true";
}

function parseTransport(v: string | undefined): "nym" | "harness" {
  if (v === undefined || v.toLowerCase() === "nym") return "nym";
  if (v.toLowerCase() === "harness") return "harness";
  throw new Error(`KOVO_TRANSPORT must be "nym" or "harness", got "${v}"`);
}

function parseLatency(v: string | undefined): [number, number] {
  if (v === undefined) return [120, 450];
  const m = /^(\d+)(?:-(\d+))?$/.exec(v);
  if (!m) throw new Error(`KOVO_HARNESS_LATENCY_MS must look like "120-450" or "0", got "${v}"`);
  const lo = Number(m[1]);
  const hi = m[2] === undefined ? lo : Number(m[2]);
  if (hi < lo || hi > 60_000) throw new Error(`KOVO_HARNESS_LATENCY_MS range is invalid: "${v}"`);
  return [lo, hi];
}

/** Reads Kovo settings from the environment, applying the documented defaults. */
export function loadConfig(env: EnvMap = process.env): KovoConfig {
  return {
    nymSocks5Url: str(env, "NYM_SOCKS5_URL") ?? "socks5h://127.0.0.1:1080",
    transport: parseTransport(str(env, "KOVO_TRANSPORT")),
    requireLiveNym: flag(env, "KOVO_REQUIRE_LIVE_NYM"),
    harnessLatencyMs: parseLatency(str(env, "KOVO_HARNESS_LATENCY_MS")),
    bscRpcUrl: str(env, "BSC_RPC_URL") ?? "https://bsc-dataseed.bnbchain.org",
    // BNB Chain's testnet endpoint on port 443 (see docs/live-nym-verification.md for why).
    bscTestnetRpcUrl: str(env, "BSC_TESTNET_RPC_URL") ?? "https://bsc-testnet.bnbchain.org",
    ipEchoUrl: str(env, "IP_ECHO_URL") ?? "https://api.ipify.org?format=json",
    ipEchoV6Url: env["IP_ECHO_V6_URL"] === undefined ? "https://api6.ipify.org?format=json" : str(env, "IP_ECHO_V6_URL"),
    publicBaseUrl: str(env, "KOVO_PUBLIC_BASE_URL"),
    alphaUrl: str(env, "KOVO_ALPHA_URL"),
    bep322Url: str(env, "KOVO_BEP322_URL"),
    baseUrl: str(env, "KOVO_BASE_URL") ?? "http://127.0.0.1:3000",
    port: Number(str(env, "PORT") ?? 3000),
    challengeMacKey: str(env, "KOVO_CHALLENGE_MAC_KEY"),
    bep322Live: flag(env, "KOVO_BEP322_LIVE"),
    trustProxy: flag(env, "KOVO_TRUST_PROXY"),
    bep322RpcUrl: str(env, "BEP322_RPC_URL") ?? "https://rpc.48.club",
    // Runtime folder for the identity file, not a bundled asset.
    dataDir: path.resolve(/* turbopackIgnore: true */ str(env, "KOVO_DATA_DIR") ?? "data"),
  };
}

export const CONTRACTS = {
  erc8004IdentityRegistry: {
    56: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
    97: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
  },
  erc5564Announcer: "0x55649E01B5Df198D18D95b5cc5051630cfD45564",
  pancakeV2Router: {
    56: "0x10ED43C718714eb63d5aA57B78B54704E256024E",
    97: "0xD99D1c33F9fC3444f8101754aBC46c52416550D1",
  },
  wbnb: {
    56: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c",
    97: "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd",
  },
  bscUsdt: "0x55d398326f99059fF775485246999027B3197955",
} as const;
