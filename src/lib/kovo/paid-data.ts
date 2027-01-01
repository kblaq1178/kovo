/** Flow 1: buy the paid signal over x402/B402, signing with the session's spending wallet. */
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { TxFailedError, payOnChain, type TxRecord } from "./onchain";
import { RpcError, type RpcContext } from "./rpc";
import { CONTRACTS } from "./config";
import { outboundHeaders, type AgentContext } from "./scrub";
import type { PaymentReceipt, SellerObservation } from "./seller";
import type { KovoSession } from "./session";
import type { KovoTransport } from "./transport/index";
import {
  AUTHORIZATION_FIELDS,
  NATIVE_TOKEN,
  ONCHAIN_AUTHORIZATION_FIELDS,
  X402_SCHEME,
  onchainTerms,
  resourceCommitment,
  decodeHeaderJson,
  encodeHeaderJson,
  signPayment,
  type OnchainOffer,
  type PaymentAuthorization,
  type PaymentChallenge,
} from "./x402";

export class PaymentFlowError extends Error {
  override readonly name = "PaymentFlowError";
}

export interface PaidDataResult {
  ok: boolean;
  http402: boolean;
  scheme: string | null;
  payer: Address;
  /**
   * The seller's challenge, for the record. Its on-chain offer is kept without its MAC: that MAC is
   * the salt of the on-chain resource commitment, used only while paying and never stored or output.
   */
  challenge: PublicChallenge | null;
  authorizationFieldsSent: string[];
  removedHeaders: string[];
  receipt: PaymentReceipt | null;
  receiptVerified: boolean;
  receiptPayerIsWallet: boolean;
  sellerObserved: SellerObservation | null;
  signal: unknown;
  failure: string | null;
  note: "Payments are signed but not settled." | "Settled on BSC Testnet and mined.";
  /** On-chain settlement (live BSC Testnet only): the mined KovoX402Settlement.pay transaction. */
  settlement: TxRecord | null;
}

/** A challenge as the agent records it: the on-chain offer without its MAC (the commitment salt). */
export type PublicChallenge = Omit<PaymentChallenge, "onchain"> & { onchain?: Omit<OnchainOffer, "mac"> };

export function publicChallenge(c: PaymentChallenge): PublicChallenge {
  if (!c.onchain) return c;
  const { mac: _salt, ...offer } = c.onchain;
  return { ...c, onchain: offer };
}

/** On-chain settlement for a live With-Kovo run: where to pay, and how to fund the wallet first. */
export interface PaidDataOnchain {
  rpc: RpcContext;
  /** BSC Testnet JSON-RPC (through the agent's transport). */
  rpcUrl: string;
  /** The agent's own KovoX402Settlement address; a challenge naming another contract is refused. */
  settlementContract: Address;
  /** Tops up and announces the session's spending wallet once (shared with the trade). */
  ensureFunded: () => Promise<unknown>;
  /** The agent's cap per on-chain payment (wei). Default 0.001 tBNB. */
  maxWei?: bigint;
  /** Receives the commitment salt, only so a report writer can refuse any file that contains it. */
  onSalt?: (salt: Hex) => void;
  tx?: Parameters<typeof payOnChain>[4];
}

export interface PaidDataOptions {
  alphaUrl: string;
  /** The agent's own spending cap per call, in token base units. Default 1 USDT. */
  maxAmount?: bigint;
  nowMs?: number;
  /** Settle on BSC Testnet when the seller offers it (live With-Kovo runs only). */
  onchain?: PaidDataOnchain;
}

/** Checks an on-chain offer before the agent pays anything. */
export function validateOnchainOffer(c: PaymentChallenge, o: PaidDataOnchain, nowMs: number): string | null {
  const offer = c.onchain;
  if (!offer) return "the seller offers no on-chain settlement";
  if (offer.chainId !== 97) return `unexpected on-chain chainId ${offer.chainId}`;
  if (offer.token !== NATIVE_TOKEN) return "unexpected on-chain token (only native tBNB)";
  if (!isAddress(offer.settlementContract) || getAddress(offer.settlementContract) !== getAddress(o.settlementContract)) return "the challenge names a different settlement contract";
  if (!isAddress(offer.recipient)) return "invalid on-chain recipient";
  const amount = BigInt(offer.amount);
  if (amount <= 0n) return "zero on-chain price";
  if (amount > (o.maxWei ?? 10n ** 15n)) return `on-chain price ${offer.amount} exceeds the agent's cap ${o.maxWei ?? 10n ** 15n}`;
  if (c.expiry * 1000 <= nowMs) return "challenge already expired";
  return null;
}

/** Checks the seller's terms before the agent signs anything. */
export function validateChallenge(c: PaymentChallenge, alphaUrl: string, maxAmount: bigint, nowMs: number): string | null {
  if (c.scheme !== X402_SCHEME) return `unsupported scheme ${c.scheme}`;
  if (c.chainId !== 56) return `unexpected chainId ${c.chainId}`;
  if (!isAddress(c.token) || getAddress(c.token) !== getAddress(CONTRACTS.bscUsdt)) return "unexpected payment token";
  if (!isAddress(c.recipient)) return "invalid recipient";
  if (BigInt(c.amount) > maxAmount) return `price ${c.amount} exceeds the agent's cap ${maxAmount}`;
  if (c.expiry * 1000 <= nowMs) return "challenge already expired";
  if (c.resource !== new URL(alphaUrl).pathname) return "challenge is for a different resource";
  return null;
}

export async function runPaidDataFlow(
  ctx: { transport: KovoTransport; session: KovoSession },
  opts: PaidDataOptions,
): Promise<PaidDataResult> {
  const { transport, session } = ctx;
  const mode = session.mode;
  const agent: AgentContext = {
    identityAddress: session.identityAddress,
    purpose: { resourceUrl: opts.alphaUrl, description: "CAKE/WBNB 15m alpha snapshot for session strategy", reason: "pre-trade-signal" },
  };
  const base = outboundHeaders(mode, agent, { accept: "application/json" });
  const result: PaidDataResult = {
    ok: false,
    http402: false,
    scheme: null,
    payer: session.spendingAddress,
    challenge: null,
    authorizationFieldsSent: [],
    removedHeaders: base.removed,
    receipt: null,
    receiptVerified: false,
    receiptPayerIsWallet: false,
    sellerObserved: null,
    signal: null,
    failure: null,
    note: "Payments are signed but not settled.",
    settlement: null,
  };

  const first = await transport.request(opts.alphaUrl, { headers: base.headers, timeoutMs: 60_000 }, { flow: "paid-data", purpose: "x402 request" });
  if (first.status !== 402) {
    result.failure = `expected HTTP 402, got ${first.status}`;
    return result;
  }
  result.http402 = true;
  const header = first.headers["x-payment-required"] ?? first.headers["payment-required"];
  const challenge = header ? decodeHeaderJson<PaymentChallenge>(header) : (JSON.parse(first.body) as { challenge: PaymentChallenge }).challenge;
  result.challenge = publicChallenge(challenge);
  result.scheme = challenge.scheme;

  const invalid = validateChallenge(challenge, opts.alphaUrl, opts.maxAmount ?? 10n ** 18n, opts.nowMs ?? Date.now());
  if (invalid) {
    result.failure = `refused to sign: ${invalid}`;
    return result;
  }

  // Live With-Kovo runs settle on BSC Testnet when the seller offers it; otherwise sign only.
  const onchain = mode === "kovo" && opts.onchain && challenge.onchain ? opts.onchain : null;
  if (onchain) {
    const bad = validateOnchainOffer(challenge, onchain, opts.nowMs ?? Date.now());
    if (bad) {
      result.failure = `refused to pay on chain: ${bad}`;
      return result;
    }
  }
  const terms = onchain ? onchainTerms(challenge.onchain!, challenge.nonce, challenge.expiry, challenge.resource) : challenge;
  const signature = await signPayment(session.spendingAccount, terms);
  if (onchain) {
    onchain.onSalt?.(challenge.onchain!.mac);
    try {
      await onchain.ensureFunded();
      result.settlement = await payOnChain(onchain.rpc, onchain.rpcUrl, session.spendingAccount, {
        settlementContract: challenge.onchain!.settlementContract,
        recipient: challenge.onchain!.recipient,
        amountWei: BigInt(challenge.onchain!.amount),
        nonce: challenge.nonce,
        expiry: challenge.expiry,
        resourceCommitment: resourceCommitment(challenge.resource, challenge.nonce, challenge.onchain!.mac),
      }, onchain.tx);
    } catch (e) {
      if (!(e instanceof TxFailedError) && !(e instanceof RpcError)) throw e;
      result.failure = `on-chain payment failed: ${e.message}`;
      return result;
    }
  }
  const minimal: PaymentAuthorization & { txHash?: Hex } = {
    scheme: X402_SCHEME,
    payer: session.spendingAddress,
    signature,
    nonce: challenge.nonce,
    expiry: challenge.expiry,
    mac: onchain ? challenge.onchain!.mac : challenge.mac,
    ...(result.settlement ? { txHash: result.settlement.txHash } : {}),
  };
  // Direct mode behaves like a typical client that echoes the whole challenge back.
  const fields = result.settlement ? ONCHAIN_AUTHORIZATION_FIELDS : AUTHORIZATION_FIELDS;
  const authorization: Record<string, unknown> =
    mode === "kovo"
      ? Object.fromEntries(fields.map((k) => [k, minimal[k as keyof typeof minimal]]))
      : { ...minimal, resource: challenge.resource, resource_url: opts.alphaUrl, description: challenge.description, reason: challenge.reason, challenge };
  result.authorizationFieldsSent = Object.keys(authorization);
  const enc = encodeHeaderJson(authorization);

  const paid = outboundHeaders(mode, agent, { accept: "application/json", "x-payment": enc, "payment-signature": enc });
  const second = await transport.request(opts.alphaUrl, { headers: paid.headers, timeoutMs: 60_000 }, { flow: "paid-data", purpose: "x402 paid retry" });
  let body: { receipt?: PaymentReceipt; observed?: SellerObservation; signal?: unknown; error?: string };
  try {
    body = JSON.parse(second.body);
  } catch {
    result.failure = `seller returned HTTP ${second.status} without JSON`;
    return result;
  }
  result.sellerObserved = body.observed ?? null;
  if (second.status !== 200 || !body.receipt) {
    result.failure = `seller rejected the payment: ${body.error ?? second.status}`;
    return result;
  }
  result.receipt = body.receipt;
  result.signal = body.signal ?? null;
  result.receiptVerified = result.settlement
    ? body.receipt.verified === true && body.receipt.settlement === "onchain-bsc-testnet" && body.receipt.txHash?.toLowerCase() === result.settlement.txHash.toLowerCase()
    : body.receipt.verified === true && body.receipt.settlement === "signed-authorization";
  if (result.receiptVerified && result.settlement) result.note = "Settled on BSC Testnet and mined.";
  result.receiptPayerIsWallet = getAddress(body.receipt.payer) === session.spendingAddress;
  result.ok = result.receiptVerified && result.receiptPayerIsWallet;
  if (!result.ok) result.failure = "receipt not verified for this wallet";
  return result;
}
