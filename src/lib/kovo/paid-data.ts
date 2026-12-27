/** Flow 1: buy the paid signal over x402/B402, signing with the session's spending wallet. */
import { getAddress, isAddress, type Address } from "viem";
import { CONTRACTS } from "./config.js";
import { outboundHeaders, type AgentContext } from "./scrub.js";
import type { PaymentReceipt, SellerObservation } from "./seller.js";
import type { KovoSession } from "./session.js";
import type { KovoTransport } from "./transport/index.js";
import {
  AUTHORIZATION_FIELDS,
  X402_SCHEME,
  decodeHeaderJson,
  encodeHeaderJson,
  signPayment,
  type PaymentAuthorization,
  type PaymentChallenge,
} from "./x402.js";

export class PaymentFlowError extends Error {
  override readonly name = "PaymentFlowError";
}

export interface PaidDataResult {
  ok: boolean;
  http402: boolean;
  scheme: string | null;
  payer: Address;
  challenge: PaymentChallenge | null;
  authorizationFieldsSent: string[];
  removedHeaders: string[];
  receipt: PaymentReceipt | null;
  receiptVerified: boolean;
  receiptPayerIsWallet: boolean;
  sellerObserved: SellerObservation | null;
  signal: unknown;
  failure: string | null;
  note: "Payments are signed but not settled.";
}

export interface PaidDataOptions {
  alphaUrl: string;
  /** The agent's own spending cap per call, in token base units. Default 1 USDT. */
  maxAmount?: bigint;
  nowMs?: number;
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
  };

  const first = await transport.request(opts.alphaUrl, { headers: base.headers, timeoutMs: 60_000 }, { flow: "paid-data", purpose: "x402 request" });
  if (first.status !== 402) {
    result.failure = `expected HTTP 402, got ${first.status}`;
    return result;
  }
  result.http402 = true;
  const header = first.headers["x-payment-required"] ?? first.headers["payment-required"];
  const challenge = header ? decodeHeaderJson<PaymentChallenge>(header) : (JSON.parse(first.body) as { challenge: PaymentChallenge }).challenge;
  result.challenge = challenge;
  result.scheme = challenge.scheme;

  const invalid = validateChallenge(challenge, opts.alphaUrl, opts.maxAmount ?? 10n ** 18n, opts.nowMs ?? Date.now());
  if (invalid) {
    result.failure = `refused to sign: ${invalid}`;
    return result;
  }

  const signature = await signPayment(session.spendingAccount, challenge);
  const minimal: PaymentAuthorization = {
    scheme: X402_SCHEME,
    payer: session.spendingAddress,
    signature,
    nonce: challenge.nonce,
    expiry: challenge.expiry,
    mac: challenge.mac,
  };
  // Direct mode behaves like a typical client that echoes the whole challenge back.
  const authorization: Record<string, unknown> =
    mode === "kovo"
      ? Object.fromEntries(AUTHORIZATION_FIELDS.map((k) => [k, minimal[k]]))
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
  result.receiptVerified = body.receipt.verified === true && body.receipt.settlement === "signed-authorization";
  result.receiptPayerIsWallet = getAddress(body.receipt.payer) === session.spendingAddress;
  result.ok = result.receiptVerified && result.receiptPayerIsWallet;
  if (!result.ok) result.failure = "receipt not verified for this wallet";
  return result;
}
