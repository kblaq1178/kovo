/**
 * ERC-5564 stealth addresses, scheme 1 (secp256k1 with view tags).
 *
 * Sender side (generateStealthAddress):
 *   1. ephemeral key pair (p_eph, P_eph)
 *   2. shared secret  S = p_eph * P_view            (compressed point, 33 bytes)
 *   3. h = keccak256(S); view tag = h[0]
 *   4. P_stealth = P_spend + h*G; stealth address = address(P_stealth)
 *
 * Recipient side:
 *   - checkStealthAddress: S = p_view * P_eph, recompute h, compare view tag, then address
 *   - computeStealthKey:   p_stealth = (p_spend + h) mod n
 */
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { concatBytes } from "@noble/hashes/utils";
import {
  CURVE_ORDER,
  addressFromPublicKey,
  bigIntTo32Bytes,
  bytesToBigInt,
  deriveScalar,
  fromHex,
  publicKeyOf,
  randomPrivateKey,
  toHex,
  type Hex,
} from "./keys.js";

export const ERC5564_SCHEME_ID = 1;
/** Chain prefix used in Kovo meta-addresses, per ERC-5564's `st:<chain>:0x...` format. */
export const META_ADDRESS_PREFIX = "st:bnb:";

const Point = secp256k1.ProjectivePoint;

export interface StealthKeys {
  spendingPrivateKey: Uint8Array;
  viewingPrivateKey: Uint8Array;
  spendingPublicKey: Uint8Array; // compressed, 33 bytes
  viewingPublicKey: Uint8Array; // compressed, 33 bytes
}

export interface StealthMetaAddress {
  spendingPublicKey: Uint8Array;
  viewingPublicKey: Uint8Array;
}

export interface GeneratedStealthAddress {
  stealthAddress: Hex;
  ephemeralPublicKey: Hex; // compressed, 33 bytes
  viewTag: number; // 0..255
  /** ERC-5564 announcement metadata: first byte is the view tag. */
  metadata: Hex;
}

/** Derives the agent's spending and viewing key pairs from its identity key (domain-separated). */
export function deriveStealthKeys(identityPrivateKey: Uint8Array): StealthKeys {
  const spendingPrivateKey = deriveScalar("kovo/erc5564/spending/v1", identityPrivateKey);
  const viewingPrivateKey = deriveScalar("kovo/erc5564/viewing/v1", identityPrivateKey);
  return {
    spendingPrivateKey,
    viewingPrivateKey,
    spendingPublicKey: publicKeyOf(spendingPrivateKey, true),
    viewingPublicKey: publicKeyOf(viewingPrivateKey, true),
  };
}

/** Encodes `st:bnb:0x<spendingPub 33 bytes><viewingPub 33 bytes>`. */
export function encodeMetaAddress(meta: StealthMetaAddress): string {
  return META_ADDRESS_PREFIX + toHex(concatBytes(meta.spendingPublicKey, meta.viewingPublicKey));
}

/** Parses an ERC-5564 meta-address. Accepts `st:<chain>:0x...` or a bare 66-byte hex string. */
export function parseMetaAddress(input: string): StealthMetaAddress {
  const m = /^(?:st:([a-z0-9]+):)?(0x[0-9a-fA-F]+)$/.exec(input.trim());
  if (!m) throw new Error("Invalid stealth meta-address format");
  const bytes = fromHex(m[2]!);
  if (bytes.length !== 66) {
    throw new Error(`Invalid stealth meta-address length: expected 66 bytes, got ${bytes.length}`);
  }
  const spendingPublicKey = bytes.slice(0, 33);
  const viewingPublicKey = bytes.slice(33);
  // Throws if either is not a valid curve point.
  Point.fromHex(spendingPublicKey).assertValidity();
  Point.fromHex(viewingPublicKey).assertValidity();
  return { spendingPublicKey, viewingPublicKey };
}

function hashedSharedSecret(priv: Uint8Array, pub: Uint8Array): Uint8Array {
  const shared = secp256k1.getSharedSecret(priv, pub, true); // compressed point
  return keccak_256(shared);
}

/** Sender side: derive a one-time stealth address for the given meta-address. */
export function generateStealthAddress(
  meta: StealthMetaAddress,
  ephemeralPrivateKey: Uint8Array = randomPrivateKey(),
): GeneratedStealthAddress {
  const h = hashedSharedSecret(ephemeralPrivateKey, meta.viewingPublicKey);
  const viewTag = h[0]!;
  const hScalar = bytesToBigInt(h) % CURVE_ORDER;
  if (hScalar === 0n) throw new Error("degenerate shared secret");
  const stealthPoint = Point.fromHex(meta.spendingPublicKey).add(Point.BASE.multiply(hScalar));
  return {
    stealthAddress: addressFromPublicKey(stealthPoint.toRawBytes(true)),
    ephemeralPublicKey: toHex(publicKeyOf(ephemeralPrivateKey, true)),
    viewTag,
    metadata: toHex(Uint8Array.of(viewTag)),
  };
}

/**
 * Recipient side: with the viewing key only, check whether an announcement belongs to us.
 * Returns the stealth address if it does, or null. The view tag lets most non-matching
 * announcements be rejected after a single hash.
 */
export function checkStealthAddress(args: {
  ephemeralPublicKey: Hex;
  viewingPrivateKey: Uint8Array;
  spendingPublicKey: Uint8Array;
  viewTag: number;
  stealthAddress?: Hex;
}): Hex | null {
  const h = hashedSharedSecret(args.viewingPrivateKey, fromHex(args.ephemeralPublicKey));
  if (h[0] !== args.viewTag) return null;
  const hScalar = bytesToBigInt(h) % CURVE_ORDER;
  const p = Point.fromHex(args.spendingPublicKey).add(Point.BASE.multiply(hScalar));
  const addr = addressFromPublicKey(p.toRawBytes(true));
  if (args.stealthAddress && addr.toLowerCase() !== args.stealthAddress.toLowerCase()) return null;
  return addr;
}

/** Recipient side: recover the stealth private key, p_stealth = (p_spend + h) mod n. */
export function computeStealthKey(args: {
  ephemeralPublicKey: Hex;
  viewingPrivateKey: Uint8Array;
  spendingPrivateKey: Uint8Array;
}): Uint8Array {
  const h = hashedSharedSecret(args.viewingPrivateKey, fromHex(args.ephemeralPublicKey));
  const k = (bytesToBigInt(args.spendingPrivateKey) + bytesToBigInt(h)) % CURVE_ORDER;
  if (k === 0n) throw new Error("degenerate stealth key");
  return bigIntTo32Bytes(k);
}
