/**
 * x402 / B402-style paid data with EIP-712 payment authorizations.
 * Payments are signed but not settled: no tokens move.
 */
import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, randomBytes, utf8ToBytes } from "@noble/hashes/utils";
import { getAddress, recoverTypedDataAddress, type Address, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { CONTRACTS } from "./config.js";

export const X402_SCHEME = "eip712" as const;
export const SETTLEMENT_NOTE = "Payments are signed but not settled.";

/** What the seller asks for (HTTP 402). */
export interface PaymentChallenge {
  scheme: typeof X402_SCHEME;
  recipient: Address;
  token: Address;
  amount: string; // base units (BSC USDT has 18 decimals)
  nonce: Hex; // 32 bytes
  expiry: number; // unix seconds
  chainId: number;
  resource: string; // path on the seller, e.g. /api/v1/alpha
  description: string;
  reason: string;
  mac: Hex; // HMAC-SHA256 over the payment terms
}

/**
 * What a Kovo agent sends back. Only these fields: no resource, description, reason,
 * and no embedded challenge. The seller reconstructs the rest from its own policy.
 */
export interface PaymentAuthorization {
  scheme: typeof X402_SCHEME;
  payer: Address;
  signature: Hex;
  nonce: Hex;
  expiry: number;
  mac: Hex;
}
export const AUTHORIZATION_FIELDS = ["scheme", "payer", "signature", "nonce", "expiry", "mac"] as const;

export const PAYMENT_TYPES = {
  Payment: [
    { name: "payer", type: "address" },
    { name: "recipient", type: "address" },
    { name: "token", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "nonce", type: "bytes32" },
    { name: "expiry", type: "uint256" },
    { name: "resource", type: "string" },
  ],
} as const;

export function paymentDomain(chainId: number) {
  return { name: "Kovo x402 Demo Seller", version: "1", chainId } as const;
}

export type PaymentTerms = Pick<PaymentChallenge, "recipient" | "token" | "amount" | "nonce" | "expiry" | "chainId" | "resource">;

export function paymentMessage(terms: PaymentTerms, payer: Address) {
  return {
    payer,
    recipient: terms.recipient,
    token: terms.token,
    amount: BigInt(terms.amount),
    nonce: terms.nonce,
    expiry: BigInt(terms.expiry),
    resource: terms.resource,
  };
}

export function signPayment(account: PrivateKeyAccount, terms: PaymentTerms): Promise<Hex> {
  return account.signTypedData({
    domain: paymentDomain(terms.chainId),
    types: PAYMENT_TYPES,
    primaryType: "Payment",
    message: paymentMessage(terms, account.address),
  });
}

export function recoverPayer(terms: PaymentTerms, payer: Address, signature: Hex): Promise<Address> {
  return recoverTypedDataAddress({
    domain: paymentDomain(terms.chainId),
    types: PAYMENT_TYPES,
    primaryType: "Payment",
    message: paymentMessage(terms, payer),
    signature,
  });
}

/** MAC over exactly the terms the payer signs; description and reason are not terms. */
export function challengeMac(key: Uint8Array, t: PaymentTerms): Hex {
  const canonical = [X402_SCHEME, t.recipient.toLowerCase(), t.token.toLowerCase(), t.amount, t.nonce.toLowerCase(), String(t.expiry), String(t.chainId), t.resource].join("|");
  return `0x${bytesToHex(hmac(sha256, key, utf8ToBytes(canonical)))}`;
}

export function randomNonce(): Hex {
  return `0x${bytesToHex(randomBytes(32))}`;
}

export function encodeHeaderJson(v: unknown): string {
  return Buffer.from(JSON.stringify(v), "utf8").toString("base64");
}
export function decodeHeaderJson<T>(v: string): T {
  const t = v.trim();
  return JSON.parse(t.startsWith("{") ? t : Buffer.from(t, "base64").toString("utf8")) as T;
}

export const DEMO_ALPHA_PRICE = {
  token: getAddress(CONTRACTS.bscUsdt),
  amount: "50000000000000000", // 0.05 USDT (18 decimals on BSC)
  chainId: 56,
};
