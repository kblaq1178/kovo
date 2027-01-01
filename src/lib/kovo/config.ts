import path from "node:path";
import { getAddress } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { KovoConfigError } from "./transport/errors";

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
  /** The seller's MAC key (KOVO_CHALLENGE_MAC_KEY). Non-enumerable: never serialized with the config. */
  challengeMacKey?: string;
  bep322Live: boolean;
  /** Demo seller and simulator trust X-Forwarded-For (only behind a tunnel or hosting proxy). */
  trustProxy: boolean;
  bep322RpcUrl: string;
  dataDir: string;
  /** The chain trades run on: "bsc-testnet" (default) or "bsc-mainnet" (opt-in, dry run only). */
  chain: KovoChain;
  /** Broadcast real signed transactions on BSC Testnet. Needs BSC_TESTNET_PRIVATE_KEY. */
  liveTx: boolean;
  /** Whether BSC_TESTNET_PRIVATE_KEY is set. The key itself is never stored here. */
  testnetSponsorConfigured: boolean;
  /** Testnet sponsor top-up sent to each fresh spending wallet before a live trade (wei). */
  testnetTopUpWei: bigint;
  /** Amount each trade swaps (wei). Default 0.0005 tBNB on testnet, 0.001 BNB on mainnet. */
  swapAmountWei: bigint;
  /** How often to poll for a broadcast transaction's receipt (ms). KOVO_TX_POLL_MS, default 2000. */
  txPollMs: number;
  /** A deployed KovoX402Settlement on BSC Testnet. Set: x402 payments can settle on chain. */
  x402SettlementAddress?: `0x${string}`;
  /** Who receives on-chain x402 payments (the seller). Default: the demo seller's address. */
  x402Recipient?: `0x${string}`;
}

export type KovoChain = "bsc-testnet" | "bsc-mainnet";

function parseChain(v: string | undefined): KovoChain {
  if (v === undefined || v.toLowerCase() === "bsc-testnet") return "bsc-testnet";
  if (v.toLowerCase() === "bsc-mainnet") return "bsc-mainnet";
  throw new KovoConfigError(`KOVO_CHAIN must be "bsc-testnet" or "bsc-mainnet", got "${v}"`);
}

/** "0.002" BNB to wei, exactly (no floating point). */
export function parseBnb(name: string, v: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,18}))?$/.exec(v);
  if (!m) throw new KovoConfigError(`${name} must be an amount in BNB such as "0.002", got "${v}"`);
  return BigInt(m[1]!) * 10n ** 18n + BigInt((m[2] ?? "").padEnd(18, "0"));
}

const KEY_FORMAT = /^(0x)?[0-9a-fA-F]{64}$/;

function parseAddress(env: EnvMap, key: string): `0x${string}` | undefined {
  const v = str(env, key);
  if (v === undefined) return undefined;
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) throw new KovoConfigError(`${key} must be a 0x-prefixed 20-byte address, got "${v}"`);
  return getAddress(v);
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
  const chain = parseChain(str(env, "KOVO_CHAIN"));
  // KOVO_X402_SETTLEMENT_ADDRESS overrides the deployed contract in CONTRACTS; "none" turns on-chain settlement off.
  const settlementOff = /^(none|off)$/i.test(str(env, "KOVO_X402_SETTLEMENT_ADDRESS") ?? "");
  const settlement = settlementOff ? undefined : (parseAddress(env, "KOVO_X402_SETTLEMENT_ADDRESS") ?? CONTRACTS.x402Settlement[97] ?? undefined);
  const liveTx = flag(env, "KOVO_LIVE_TX");
  const rawKey = str(env, "BSC_TESTNET_PRIVATE_KEY");
  // Messages never include the key or any part of it.
  if (rawKey !== undefined && !KEY_FORMAT.test(rawKey)) {
    throw new KovoConfigError("BSC_TESTNET_PRIVATE_KEY is set but is not a 32-byte hex private key (64 hex characters, optionally with 0x).");
  }
  // The seller's MAC key derives every commitment salt: a short, guessable value would let anyone recompute them.
  const macKey = str(env, "KOVO_CHALLENGE_MAC_KEY");
  if (macKey !== undefined && macKey.length < 32) {
    throw new KovoConfigError("KOVO_CHALLENGE_MAC_KEY is too short: use a random secret of at least 32 characters, or leave it unset for a random key per process.");
  }
  if (liveTx && chain !== "bsc-testnet") {
    throw new KovoConfigError("KOVO_LIVE_TX=1 broadcasts real transactions on BSC Testnet only. Set KOVO_CHAIN=bsc-testnet, or KOVO_LIVE_TX=0 for a mainnet dry run.");
  }
  if (liveTx && rawKey === undefined) {
    throw new KovoConfigError(
      "KOVO_LIVE_TX=1 needs a funded BSC Testnet key: set BSC_TESTNET_PRIVATE_KEY in .env (a testnet-only wallet holding some tBNB from a faucet). It tops up each fresh spending wallet and pays the identity's registration gas. Set KOVO_LIVE_TX=0 for the dry run.",
    );
  }
  const config: KovoConfig = {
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
    bep322Live: flag(env, "KOVO_BEP322_LIVE"),
    trustProxy: flag(env, "KOVO_TRUST_PROXY"),
    bep322RpcUrl: str(env, "BEP322_RPC_URL") ?? "https://rpc.48.club",
    // Runtime folder for the identity file, not a bundled asset.
    dataDir: path.resolve(/* turbopackIgnore: true */ str(env, "KOVO_DATA_DIR") ?? "data"),
    chain,
    liveTx,
    testnetSponsorConfigured: rawKey !== undefined,
    // 0.002 tBNB covers the 0.0005 trade, the 0.0001 on-chain payment and gas (the first live run
    // on BSC Testnet used about 0.00062 and left 0.00138 in the wallet).
    testnetTopUpWei: parseBnb("KOVO_TESTNET_TOPUP_BNB", str(env, "KOVO_TESTNET_TOPUP_BNB") ?? "0.002"),
    swapAmountWei: parseBnb("KOVO_SWAP_AMOUNT_BNB", str(env, "KOVO_SWAP_AMOUNT_BNB") ?? (chain === "bsc-testnet" ? "0.0005" : "0.001")),
    txPollMs: Math.max(1, Number(str(env, "KOVO_TX_POLL_MS") ?? 2000) || 2000),
    ...(settlement ? { x402SettlementAddress: settlement } : {}),
    ...(parseAddress(env, "KOVO_X402_RECIPIENT") ? { x402Recipient: parseAddress(env, "KOVO_X402_RECIPIENT")! } : {}),
  };
  // Kept off the enumerable fields, so serializing or spreading the config never includes it.
  if (macKey !== undefined) Object.defineProperty(config, "challengeMacKey", { value: macKey, enumerable: false });
  return config;
}

/** The testnet sponsor (funding and gas) signer, with the key kept out of every enumerable field. */
export interface TestnetSponsor {
  readonly account: PrivateKeyAccount;
  /** The key's bytes, only for leak checks (assertNoSecrets). Not enumerable, never serialized. */
  readonly secretForLeakCheck: Uint8Array;
}

/**
 * Reads BSC_TESTNET_PRIVATE_KEY as the server/CLI-side testnet sponsor, or null when it is unset.
 * The key is never logged, returned, or stored on the config object: the returned object exposes the
 * viem account (which holds no key field) and, non-enumerably, the bytes for leak checks.
 */
export function loadTestnetSponsor(env: EnvMap = process.env): TestnetSponsor | null {
  const raw = str(env, "BSC_TESTNET_PRIVATE_KEY");
  if (raw === undefined) return null;
  if (!KEY_FORMAT.test(raw)) throw new KovoConfigError("BSC_TESTNET_PRIVATE_KEY is set but is not a 32-byte hex private key (64 hex characters, optionally with 0x).");
  const hex = (raw.startsWith("0x") ? raw : `0x${raw}`).toLowerCase() as `0x${string}`;
  const out = { account: privateKeyToAccount(hex) } as TestnetSponsor;
  Object.defineProperty(out, "secretForLeakCheck", { value: Uint8Array.from(Buffer.from(hex.slice(2), "hex")), enumerable: false });
  Object.defineProperty(out, "toJSON", { value: () => ({ address: out.account.address }), enumerable: false });
  return out;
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
  /**
   * BSC Testnet trade token, checked on chain 97 on 2026-12-28: BUSD (18 decimals) in the
   * PancakeSwap V2 pair 0x85EcDcdd01EbE0BfD0Aba74B81Ca6d7F4A53582b (factory
   * 0x6725F303b657a9451d8BA641348b6761A6CC7a17), about 12.46 WBNB and 5,841 BUSD in reserve;
   * getAmountsOut(0.0005 tBNB, [WBNB, BUSD]) returned 0.2338 BUSD.
   */
  busdTestnet: "0x78867BbEeF44f2326bF8DDd1941a4439382EF2A7",
  pancakeV2Factory: { 97: "0x6725F303b657a9451d8BA641348b6761A6CC7a17" },
  pancakeV2PairWbnbBusdTestnet: "0x85EcDcdd01EbE0BfD0Aba74B81Ca6d7F4A53582b",
  /**
   * KovoX402Settlement (contracts/KovoX402Settlement.sol) on BSC Testnet, deployed with
   * `kovo deploy-x402 --live-tx` through live Nym on 2027-01-01 (block 151788498, deployment tx
   * 0xc54e90824a3850b311466f4fadf9784981d215a3835bf8f6da3fde7fafd86401); the code at the address matches the compiled contract. On-chain x402
   * settlement uses it by default; KOVO_X402_SETTLEMENT_ADDRESS overrides it, and "none" turns it off.
   */
  x402Settlement: { 97: "0x28c7486AcbfA3a555f183A5E5a74Cc4D3F7EdaAA" as `0x${string}` | null },
} as const;

export const CHAINS = {
  "bsc-mainnet": { id: 56, name: "BSC Mainnet", explorer: "https://bscscan.com" },
  "bsc-testnet": { id: 97, name: "BSC Testnet", explorer: "https://testnet.bscscan.com" },
} as const;
