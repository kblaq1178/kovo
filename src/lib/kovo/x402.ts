/**
 * x402 / B402-style paid data with EIP-712 payment authorizations. By default payments are signed
 * but not settled: no tokens move. A seller with a KovoX402Settlement contract also offers on-chain
 * settlement in native tBNB on BSC Testnet, which a live Kovo agent can take.
 */
import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, randomBytes, utf8ToBytes } from "@noble/hashes/utils";
import { concat, getAddress, hexToBytes, keccak256, recoverTypedDataAddress, stringToBytes, type Address, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { CONTRACTS } from "./config";

export const X402_SCHEME = "eip712" as const;
export const SETTLEMENT_NOTE = "Payments are signed but not settled.";

/** What the seller asks for (HTTP 402). */
/** Native BNB (tBNB on BSC Testnet), as the token address of an on-chain offer. */
export const NATIVE_TOKEN = "0x0000000000000000000000000000000000000000" as const;
/** The on-chain x402 price: 0.0001 tBNB. */
export const ONCHAIN_PRICE_WEI = 100_000_000_000_000n;
export const ONCHAIN_SETTLEMENT_NOTE = "Settled on BSC Testnet and mined.";

/**
 * An optional second way to pay the same challenge: native tBNB on BSC Testnet through the
 * KovoX402Settlement contract. Same nonce, expiry and resource; its own terms and MAC.
 */
export interface OnchainOffer {
  chainId: 97;
  token: typeof NATIVE_TOKEN;
  amount: string;
  recipient: Address;
  settlementContract: Address;
  mac: Hex;
}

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
  /** Present when the seller can verify on-chain settlement on BSC Testnet. */
  onchain?: OnchainOffer;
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
/** With on-chain settlement, the authorization also names the mined transaction (still nothing else). */
export const ONCHAIN_AUTHORIZATION_FIELDS = [...AUTHORIZATION_FIELDS, "txHash"] as const;

/** The terms an on-chain offer asks the payer to sign: the offer's price on chain 97, the challenge's nonce, expiry and resource. */
export function onchainTerms(offer: Pick<OnchainOffer, "recipient" | "amount">, nonce: Hex, expiry: number, resource: string): PaymentTerms {
  return { recipient: offer.recipient, token: NATIVE_TOKEN, amount: offer.amount, chainId: 97, nonce, expiry, resource };
}

/** MAC over an on-chain offer: its terms plus the settlement contract. */
export function onchainMac(key: Uint8Array, t: PaymentTerms, settlementContract: Address): Hex {
  const canonical = ["onchain", X402_SCHEME, t.recipient.toLowerCase(), t.token.toLowerCase(), t.amount, t.nonce.toLowerCase(), String(t.expiry), String(t.chainId), t.resource, settlementContract.toLowerCase()].join("|");
  return `0x${bytesToHex(hmac(sha256, key, utf8ToBytes(canonical)))}`;
}

/**
 * What the contract records about the resource: keccak256(resource || nonce || salt), where the
 * salt is the on-chain offer's MAC (32 bytes, keyed by the seller's secret). The nonce is public in
 * the PaymentSettled event, but the salt never goes on chain, so observers cannot test known paths;
 * the payer has the MAC from the challenge, and the seller recomputes it.
 */
export function resourceCommitment(resource: string, nonce: Hex, salt: Hex): Hex {
  if (hexToBytes(nonce).length !== 32 || hexToBytes(salt).length !== 32) throw new Error("resourceCommitment needs a 32-byte nonce and a 32-byte salt");
  return keccak256(concat([stringToBytes(resource), nonce, salt]));
}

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
