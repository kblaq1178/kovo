/**
 * Demo paid-data seller (CAKE/WBNB 15-minute signal) and the observation record of what it
 * actually received. Framework-agnostic: the demo server and the website wrap `handle()`.
 */
import { keccak_256 } from "@noble/hashes/sha3";
import { randomBytes, utf8ToBytes } from "@noble/hashes/utils";
import { getAddress, isAddress, isHex, type Address, type Hex } from "viem";
import { IDENTIFYING_HEADERS, isLoopbackAddress, normalizeIp } from "./scrub";
import {
  AUTHORIZATION_FIELDS,
  DEMO_ALPHA_PRICE,
  SETTLEMENT_NOTE,
  X402_SCHEME,
  challengeMac,
  decodeHeaderJson,
  encodeHeaderJson,
  randomNonce,
  recoverPayer,
  NATIVE_TOKEN,
  ONCHAIN_PRICE_WEI,
  ONCHAIN_SETTLEMENT_NOTE,
  onchainMac,
  onchainTerms,
  resourceCommitment,
  type OnchainOffer,
  type PaymentAuthorization,
  type PaymentChallenge,
  type PaymentTerms,
} from "./x402";
import { checkSettlementReceipt, explorerTxUrl } from "./onchain";

export interface SimpleRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: string;
  /** The network peer of this connection, when the server knows it. */
  remoteAddress?: string;
}

/**
 * How the demo services treat forwarding headers (X-Forwarded-For). They are trusted only when
 * explicitly configured (KOVO_TRUST_PROXY=1, or `kovo serve-demo --trust-proxy`), because the
 * services then run behind a tunnel or hosting proxy that adds them.
 *   trusted:     the caller IP is taken from them, and they are not counted as headers the
 *                caller sent (the proxy added them).
 *   not-trusted: the caller IP is the connection's own peer address, and a non-loopback
 *                forwarding header is counted as an identifying header the caller sent.
 */
export type ForwardedHeaders = "trusted" | "not-trusted";

/** Whether a header the service received counts as an identifying header the caller sent. */
export function countsAsCallerHeader(name: string, value: string, trustProxy: boolean): boolean {
  if (name !== "x-forwarded-for") return true;
  if (trustProxy) return false;
  return !value.split(",").every((ip) => isLoopbackAddress(ip));
}
export interface SimpleResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export const ALPHA_PATH = "/api/v1/alpha";
export const ALPHA_DESCRIPTION = "CAKE/WBNB 15m alpha snapshot for session strategy";
export const ALPHA_REASON = "pre-trade-signal";

/** What the seller saw from the buyer, across the 402 request and the paid retry. */
export interface SellerObservation {
  id: string;
  at: string;
  nonce: Hex | null;
  callerIp: string | null;
  payer: Address | null;
  resourceUrl: string | null;
  description: string | null;
  reason: string | null;
  identifyingHeaders: Record<string, string>;
  /** Whether this seller was configured to trust forwarding headers (behind a tunnel or host). */
  forwardedHeaders: ForwardedHeaders;
  authorizationFields: string[];
  embeddedChallenge: boolean;
  http402Issued: boolean;
  receiptVerified: boolean;
  rejection: string | null;
}

export interface PaymentReceipt {
  receiptId: string;
  settlement: "signed-authorization" | "onchain-bsc-testnet";
  verified: true;
  payer: Address;
  recipient: Address;
  token: Address;
  amount: string;
  chainId: number;
  nonce: Hex;
  resource: string;
  issuedAt: string;
  note: typeof SETTLEMENT_NOTE | typeof ONCHAIN_SETTLEMENT_NOTE;
  /** On-chain settlement only: the mined KovoX402Settlement.pay transaction. */
  txHash?: Hex;
  blockNumber?: number;
  explorerUrl?: string;
}

/** On-chain x402 settlement on BSC Testnet: what the seller offers and how it checks payments. */
export interface SellerOnchainOptions {
  settlementContract: Address;
  /** BSC Testnet JSON-RPC the seller uses to read receipts (its own connection, not the agent's). */
  rpcUrl: string;
  /** Who receives on-chain payments. Default: the seller's recipient. */
  recipient?: Address;
  /** Default ONCHAIN_PRICE_WEI (0.0001 tBNB). */
  priceWei?: bigint;
  /** How often to look for the receipt before giving up (the payer waits for it, so 1 is usually enough). */
  receiptAttempts?: number;
  receiptDelayMs?: number;
}

export interface SellerOptions {
  macKey?: string | Uint8Array;
  recipient?: Address;
  ttlSeconds?: number;
  now?: () => number; // ms
  /** Trust X-Forwarded-For (only when running behind a tunnel or hosting proxy). Default false. */
  trustProxy?: boolean;
  /** Also offer, and verify, on-chain settlement on BSC Testnet. */
  onchain?: SellerOnchainOptions;
}

function lower(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) out[k.toLowerCase()] = v;
  return out;
}

/**
 * Caller IP as the service sees it. Forwarding headers are read only when trusted (configured);
 * otherwise only the connection's own peer address counts.
 */
export function callerIpOf(req: SimpleRequest, trustProxy: boolean): string | null {
  if (trustProxy) {
    const xff = (lower(req.headers)["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const external = xff.find((ip) => !isLoopbackAddress(ip));
    if (external) return normalizeIp(external);
  }
  return req.remoteAddress ? normalizeIp(req.remoteAddress) : null;
}

function firstOf(h: Record<string, string>, names: string[]): string | null {
  for (const n of names) if (h[n]) return h[n]!;
  return null;
}

export function demoSellerAddress(): Address {
  return getAddress(`0x${Buffer.from(keccak_256(utf8ToBytes("kovo/demo-seller/v1")).slice(-20)).toString("hex")}`);
}

/** The seller's on-chain settlement option from config: on when KOVO_X402_SETTLEMENT_ADDRESS is set. */
export function sellerOnchain(c: { x402SettlementAddress?: Address; x402Recipient?: Address; bscTestnetRpcUrl: string }): { onchain?: SellerOnchainOptions } {
  return c.x402SettlementAddress
    ? { onchain: { settlementContract: c.x402SettlementAddress, rpcUrl: c.bscTestnetRpcUrl, ...(c.x402Recipient ? { recipient: c.x402Recipient } : {}) } }
    : {};
}

export class AlphaSeller {
  readonly recipient: Address;
  readonly trustProxy: boolean;
  // JS-private: the key from which every challenge MAC, and so every commitment salt, is derived.
  // It never leaves this object and is not serialized with it.
  #macKey: Uint8Array;
  private ttl: number;
  private now: () => number;
  // Issued challenges hold on-chain offer MACs (commitment salts): JS-private too.
  #issued = new Map<string, { challenge: PaymentChallenge; obs: SellerObservation }>();
  private used = new Set<string>();
  readonly observations: SellerObservation[] = [];
  readonly onchain: (Required<Pick<SellerOnchainOptions, "settlementContract" | "rpcUrl" | "recipient" | "priceWei">> & SellerOnchainOptions) | null;
  private chainChecked = false;

  constructor(opts: SellerOptions = {}) {
    this.recipient = opts.recipient ?? demoSellerAddress();
    this.trustProxy = opts.trustProxy === true;
    this.#macKey =
      opts.macKey === undefined ? randomBytes(32) : typeof opts.macKey === "string" ? utf8ToBytes(opts.macKey) : opts.macKey;
    this.ttl = opts.ttlSeconds ?? 120;
    this.now = opts.now ?? (() => Date.now());
    this.onchain = opts.onchain
      ? { ...opts.onchain, settlementContract: getAddress(opts.onchain.settlementContract), recipient: getAddress(opts.onchain.recipient ?? this.recipient), priceWei: opts.onchain.priceWei ?? ONCHAIN_PRICE_WEI }
      : null;
  }

  private onchainOffer(nonce: Hex, expiry: number, resource: string): OnchainOffer | undefined {
    if (!this.onchain) return undefined;
    const t = onchainTerms({ recipient: this.onchain.recipient, amount: this.onchain.priceWei.toString() }, nonce, expiry, resource);
    return { chainId: 97, token: NATIVE_TOKEN, amount: t.amount, recipient: t.recipient, settlementContract: this.onchain.settlementContract, mac: onchainMac(this.#macKey, t, this.onchain.settlementContract) };
  }

  /** The seller's own read of a receipt on BSC Testnet (with a few retries for a lagging node). */
  private async readReceipt(txHash: Hex): Promise<{ receipt: Parameters<typeof checkSettlementReceipt>[0]; error: string | null }> {
    const o = this.onchain!;
    const call = async (method: string, params: unknown[]) => {
      const r = await fetch(o.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      const j = (await r.json()) as { result?: unknown; error?: { message: string } };
      if (j.error) throw new Error(j.error.message);
      return j.result;
    };
    try {
      if (!this.chainChecked) {
        if (BigInt(String(await call("eth_chainId", []))) !== 97n) return { receipt: null, error: "settlement-rpc-not-bsc-testnet" };
        this.chainChecked = true;
      }
      const attempts = Math.max(1, o.receiptAttempts ?? 5);
      for (let i = 0; i < attempts; i++) {
        const receipt = (await call("eth_getTransactionReceipt", [txHash])) as Parameters<typeof checkSettlementReceipt>[0];
        if (receipt) return { receipt, error: null };
        if (i < attempts - 1) await new Promise((r) => setTimeout(r, o.receiptDelayMs ?? 1500));
      }
      return { receipt: null, error: null };
    } catch {
      return { receipt: null, error: "settlement-rpc-unavailable" };
    }
  }

  private terms(nonce: Hex, expiry: number, resource: string): PaymentTerms {
    return { recipient: this.recipient, token: DEMO_ALPHA_PRICE.token, amount: DEMO_ALPHA_PRICE.amount, chainId: DEMO_ALPHA_PRICE.chainId, nonce, expiry, resource };
  }

  issueChallenge(resource = ALPHA_PATH): PaymentChallenge {
    const nonce = randomNonce();
    const expiry = Math.floor(this.now() / 1000) + this.ttl;
    const t = this.terms(nonce, expiry, resource);
    const onchain = this.onchainOffer(nonce, expiry, resource);
    return { scheme: X402_SCHEME, ...t, description: ALPHA_DESCRIPTION, reason: ALPHA_REASON, mac: challengeMac(this.#macKey, t), ...(onchain ? { onchain } : {}) };
  }

  private observe(req: SimpleRequest, prior?: SellerObservation): SellerObservation {
    const h = lower(req.headers);
    const identifying: Record<string, string> = { ...(prior?.identifyingHeaders ?? {}) };
    for (const name of IDENTIFYING_HEADERS) {
      const v = h[name];
      if (!v) continue;
      if (!countsAsCallerHeader(name, v, this.trustProxy)) continue;
      identifying[name] = v;
    }
    return {
      id: prior?.id ?? `obs_${Buffer.from(randomBytes(6)).toString("hex")}`,
      at: prior?.at ?? new Date(this.now()).toISOString(),
      nonce: prior?.nonce ?? null,
      callerIp: callerIpOf(req, this.trustProxy) ?? prior?.callerIp ?? null,
      forwardedHeaders: this.forwardedHeaders,
      payer: prior?.payer ?? null,
      resourceUrl: firstOf(h, ["x-resource-url", "resource-url", "x-kovo-resource-url"]) ?? prior?.resourceUrl ?? null,
      description: firstOf(h, ["x-description", "description", "x-kovo-description"]) ?? prior?.description ?? null,
      reason: firstOf(h, ["x-reason", "reason", "x-kovo-reason"]) ?? prior?.reason ?? null,
      identifyingHeaders: identifying,
      authorizationFields: prior?.authorizationFields ?? [],
      embeddedChallenge: prior?.embeddedChallenge ?? false,
      http402Issued: prior?.http402Issued ?? false,
      receiptVerified: false,
      rejection: null,
    };
  }

  private record(o: SellerObservation): SellerObservation {
    const i = this.observations.findIndex((x) => x.id === o.id);
    if (i >= 0) this.observations[i] = o;
    else this.observations.push(o);
    if (this.observations.length > 500) this.observations.splice(0, this.observations.length - 500);
    return o;
  }

  get forwardedHeaders(): ForwardedHeaders {
    return this.trustProxy ? "trusted" : "not-trusted";
  }

  findObservation(id: string): SellerObservation | undefined {
    return this.observations.find((o) => o.id === id);
  }

  private json(status: number, body: unknown, headers: Record<string, string> = {}): SimpleResponse {
    return { status, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) };
  }

  async handle(req: SimpleRequest): Promise<SimpleResponse> {
    const resource = new URL(req.path, "http://seller.local").pathname;
    const h = lower(req.headers);
    const paymentHeader = h["x-payment"] ?? h["payment-signature"];

    if (!paymentHeader) {
      const challenge = this.issueChallenge(resource);
      const obs = this.observe(req);
      obs.nonce = challenge.nonce;
      obs.http402Issued = true;
      this.#issued.set(challenge.nonce, { challenge, obs: this.record(obs) });
      const enc = encodeHeaderJson(challenge);
      return this.json(402, { error: "payment-required", challenge, observationId: obs.id, forwardedHeaders: this.forwardedHeaders }, {
        "x-payment-required": enc,
        "payment-required": enc,
      });
    }

    const reject = (code: string, prior?: SellerObservation) => {
      const obs = this.record({ ...this.observe(req, prior), rejection: code });
      return this.json(402, { error: code, observationId: obs.id });
    };

    let auth: PaymentAuthorization & Record<string, unknown>;
    try {
      auth = decodeHeaderJson(paymentHeader);
    } catch {
      return reject("malformed-authorization");
    }
    if (auth.scheme !== X402_SCHEME || !isAddress(auth.payer ?? "") || !isHex(auth.signature) || !isHex(auth.nonce) || !isHex(auth.mac) || typeof auth.expiry !== "number") {
      return reject("malformed-authorization");
    }

    const stored = this.#issued.get(auth.nonce);
    const prior = stored?.obs;
    const fields = Object.keys(auth);
    const obsBase = (o: SellerObservation): SellerObservation => ({
      ...o,
      nonce: auth.nonce,
      payer: getAddress(auth.payer),
      authorizationFields: fields,
      embeddedChallenge: "challenge" in auth,
      // A payer that echoes the optional metadata inside its authorization leaks it too.
      resourceUrl: o.resourceUrl ?? (typeof auth.resource === "string" ? auth.resource : typeof auth.resource_url === "string" ? auth.resource_url : null),
      description: o.description ?? (typeof auth.description === "string" ? auth.description : null),
      reason: o.reason ?? (typeof auth.reason === "string" ? auth.reason : null),
    });
    const fail = (code: string) => {
      const obs = this.record({ ...obsBase(this.observe(req, prior)), rejection: code });
      return this.json(402, { error: code, observationId: obs.id });
    };

    // On-chain settlement: the authorization names a mined KovoX402Settlement.pay transaction.
    const txHash = typeof auth.txHash === "string" ? (auth.txHash as string) : null;
    if (txHash !== null && (!this.onchain || !/^0x[0-9a-fA-F]{64}$/.test(txHash))) return fail(this.onchain ? "malformed-authorization" : "onchain-not-offered");

    // Only a challenge this seller issued: stored, or reconstructed from policy and checked by MAC.
    const terms = txHash ? onchainTerms({ recipient: this.onchain!.recipient, amount: this.onchain!.priceWei.toString() }, auth.nonce, auth.expiry, resource) : this.terms(auth.nonce, auth.expiry, resource);
    const expectedMac = txHash ? onchainMac(this.#macKey, terms, this.onchain!.settlementContract) : challengeMac(this.#macKey, terms);
    if (auth.mac.toLowerCase() !== expectedMac.toLowerCase()) return fail(stored ? "tampered-terms" : "unknown-challenge");
    if (stored && (stored.challenge.expiry !== auth.expiry || stored.challenge.resource !== resource)) return fail("tampered-terms");
    if (auth.expiry * 1000 <= this.now()) return fail("expired");
    if (this.used.has(auth.nonce.toLowerCase())) return fail("nonce-reused");

    let recovered: Address;
    try {
      recovered = await recoverPayer(terms, getAddress(auth.payer), auth.signature);
    } catch {
      return fail("bad-signature");
    }
    if (recovered !== getAddress(auth.payer)) return fail("wrong-signer");

    // On chain: the mined transaction must have paid exactly this challenge, from this payer.
    let settled: { blockNumber: number } | null = null;
    if (txHash) {
      const { receipt, error } = await this.readReceipt(txHash as Hex);
      if (error) return fail(error);
      const problem = checkSettlementReceipt(receipt, {
        settlementContract: this.onchain!.settlementContract,
        payer: recovered,
        recipient: this.onchain!.recipient,
        amountWei: this.onchain!.priceWei,
        nonce: auth.nonce,
        // The salt is the on-chain offer's MAC, which this seller recomputed above (expectedMac).
        resourceCommitment: resourceCommitment(resource, auth.nonce, expectedMac),
      });
      if (problem) return fail(problem);
      settled = { blockNumber: Number(BigInt(receipt!.blockNumber)) };
    }

    this.used.add(auth.nonce.toLowerCase());
    this.#issued.delete(auth.nonce);
    const obs = this.record({ ...obsBase(this.observe(req, prior)), receiptVerified: true });
    const receipt: PaymentReceipt = {
      receiptId: `rcpt_${Buffer.from(randomBytes(8)).toString("hex")}`,
      settlement: settled ? "onchain-bsc-testnet" : "signed-authorization",
      verified: true,
      payer: recovered,
      recipient: terms.recipient,
      token: terms.token,
      amount: terms.amount,
      chainId: terms.chainId,
      nonce: auth.nonce,
      resource,
      issuedAt: new Date(this.now()).toISOString(),
      note: settled ? ONCHAIN_SETTLEMENT_NOTE : SETTLEMENT_NOTE,
      ...(settled ? { txHash: txHash as Hex, blockNumber: settled.blockNumber, explorerUrl: explorerTxUrl(97, txHash as Hex) } : {}),
    };
    return this.json(200, { signal: demoSignal(this.now()), receipt, observed: obs, observationId: obs.id });
  }
}

export function demoSignal(nowMs: number) {
  const bucket = Math.floor(nowMs / (15 * 60_000));
  const bias = (bucket * 2654435761) % 100;
  return {
    pair: "CAKE/WBNB",
    interval: "15m",
    snapshotAt: new Date(bucket * 15 * 60_000).toISOString(),
    signal: bias >= 50 ? "long" : "flat",
    confidence: Number((0.5 + (bias % 40) / 100).toFixed(2)),
    note: "Demo signal for the Kovo demo. Not financial advice.",
  };
}

export { AUTHORIZATION_FIELDS };
