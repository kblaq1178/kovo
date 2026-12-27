import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils";

export type Hex = `0x${string}`;

export const CURVE_ORDER = secp256k1.CURVE.n;

export function toHex(bytes: Uint8Array): Hex {
  return `0x${bytesToHex(bytes)}`;
}

export function fromHex(hex: string): Uint8Array {
  return hexToBytes(hex.startsWith("0x") ? hex.slice(2) : hex);
}

export function bytesToBigInt(bytes: Uint8Array): bigint {
  return bytes.length === 0 ? 0n : BigInt(`0x${bytesToHex(bytes)}`);
}

export function bigIntTo32Bytes(n: bigint): Uint8Array {
  return hexToBytes(n.toString(16).padStart(64, "0"));
}

/** Maps arbitrary bytes to a valid secp256k1 scalar in [1, n-1]. */
export function scalarFromBytes(bytes: Uint8Array): bigint {
  return (bytesToBigInt(bytes) % (CURVE_ORDER - 1n)) + 1n;
}

/** Domain-separated key derivation: keccak256(tag || ikm) mapped to a valid private key. */
export function deriveScalar(tag: string, ...ikm: Uint8Array[]): Uint8Array {
  return bigIntTo32Bytes(scalarFromBytes(keccak_256(concatBytes(utf8ToBytes(tag), ...ikm))));
}

export function randomPrivateKey(): Uint8Array {
  return secp256k1.utils.randomPrivateKey();
}

export function publicKeyOf(priv: Uint8Array, compressed = true): Uint8Array {
  return secp256k1.getPublicKey(priv, compressed);
}

/** Ethereum address from a (compressed or uncompressed) secp256k1 public key, EIP-55 checksummed. */
export function addressFromPublicKey(pub: Uint8Array): Hex {
  const uncompressed = secp256k1.ProjectivePoint.fromHex(pub).toRawBytes(false);
  const addr = bytesToHex(keccak_256(uncompressed.slice(1)).slice(-20));
  return checksum(addr);
}

export function checksum(addrNo0x: string): Hex {
  const lower = addrNo0x.toLowerCase().replace(/^0x/, "");
  const hash = bytesToHex(keccak_256(utf8ToBytes(lower)));
  let out = "0x";
  for (let i = 0; i < lower.length; i++) {
    out += parseInt(hash[i]!, 16) >= 8 ? lower[i]!.toUpperCase() : lower[i]!;
  }
  return out as Hex;
}
