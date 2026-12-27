import { describe, expect, it } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { privateKeyToAccount } from "viem/accounts";
import { toHex, addressFromPublicKey, publicKeyOf, fromHex } from "../src/lib/kovo/crypto/keys.js";
import {
  checkStealthAddress,
  computeStealthKey,
  deriveStealthKeys,
  encodeMetaAddress,
  generateStealthAddress,
  parseMetaAddress,
} from "../src/lib/kovo/crypto/stealth.js";

const identityKey = fromHex("0x" + "11".repeat(32));
const keys = deriveStealthKeys(identityKey);

describe("ERC-5564 stealth derivation", () => {
  it("derives distinct spending and viewing keys, deterministically", () => {
    const again = deriveStealthKeys(identityKey);
    expect(toHex(again.spendingPrivateKey)).toBe(toHex(keys.spendingPrivateKey));
    expect(toHex(keys.spendingPrivateKey)).not.toBe(toHex(keys.viewingPrivateKey));
    expect(keys.spendingPublicKey.length).toBe(33);
    expect(keys.viewingPublicKey.length).toBe(33);
  });

  it("recovered stealth private key controls the announced stealth address", () => {
    for (let i = 0; i < 25; i++) {
      const gen = generateStealthAddress(keys);
      const priv = computeStealthKey({
        ephemeralPublicKey: gen.ephemeralPublicKey,
        viewingPrivateKey: keys.viewingPrivateKey,
        spendingPrivateKey: keys.spendingPrivateKey,
      });
      // Independent check through viem's account derivation.
      expect(privateKeyToAccount(toHex(priv)).address).toBe(gen.stealthAddress);
    }
  });

  it("matches the ERC-5564 construction computed independently", () => {
    const eph = fromHex("0x" + "22".repeat(32));
    const gen = generateStealthAddress(keys, eph);
    // S = p_view * P_eph (receiver side) must equal p_eph * P_view (sender side)
    const sSender = secp256k1.getSharedSecret(eph, keys.viewingPublicKey, true);
    const sReceiver = secp256k1.getSharedSecret(keys.viewingPrivateKey, fromHex(gen.ephemeralPublicKey), true);
    expect(toHex(sSender)).toBe(toHex(sReceiver));
    const h = keccak_256(sSender);
    expect(gen.viewTag).toBe(h[0]);
    expect(gen.metadata).toBe(toHex(Uint8Array.of(h[0]!)));
    const n = secp256k1.CURVE.n;
    const hBig = BigInt(toHex(h)) % n;
    const expected = secp256k1.ProjectivePoint.fromHex(keys.spendingPublicKey).add(
      secp256k1.ProjectivePoint.BASE.multiply(hBig),
    );
    expect(addressFromPublicKey(expected.toRawBytes(true))).toBe(gen.stealthAddress);
  });

  it("matches an independent ERC-5564 implementation (ScopeLift stealth-address-sdk vector)", () => {
    // Generated once with @scopelift/stealth-address-sdk from the same meta-address and
    // ephemeral key 0x22..22; pinned here so the derivation can never drift silently.
    const gen = generateStealthAddress(keys, fromHex("0x" + "22".repeat(32)));
    expect(gen.stealthAddress).toBe("0x1495b931F541ac86e1EecF42c6D6106ffe7e10ee");
    expect(gen.ephemeralPublicKey).toBe("0x02466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27");
    expect(gen.viewTag).toBe(0x08);
  });

  it("view tag check accepts our announcements and rejects others", () => {
    const gen = generateStealthAddress(keys);
    expect(
      checkStealthAddress({
        ephemeralPublicKey: gen.ephemeralPublicKey,
        viewingPrivateKey: keys.viewingPrivateKey,
        spendingPublicKey: keys.spendingPublicKey,
        viewTag: gen.viewTag,
        stealthAddress: gen.stealthAddress,
      }),
    ).toBe(gen.stealthAddress);

    // Wrong view tag: rejected immediately.
    expect(
      checkStealthAddress({
        ephemeralPublicKey: gen.ephemeralPublicKey,
        viewingPrivateKey: keys.viewingPrivateKey,
        spendingPublicKey: keys.spendingPublicKey,
        viewTag: (gen.viewTag + 1) % 256,
      }),
    ).toBeNull();

    // Someone else's viewing key: not ours.
    const other = deriveStealthKeys(fromHex("0x" + "33".repeat(32)));
    expect(
      checkStealthAddress({
        ephemeralPublicKey: gen.ephemeralPublicKey,
        viewingPrivateKey: other.viewingPrivateKey,
        spendingPublicKey: other.spendingPublicKey,
        viewTag: gen.viewTag,
        stealthAddress: gen.stealthAddress,
      }),
    ).toBeNull();
  });

  it("new ephemeral keys give new addresses", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) seen.add(generateStealthAddress(keys).stealthAddress);
    expect(seen.size).toBe(50);
  });
});

describe("stealth meta-address", () => {
  it("encodes as st:bnb:0x + 66 bytes and round-trips", () => {
    const meta = encodeMetaAddress(keys);
    expect(meta).toMatch(/^st:bnb:0x[0-9a-f]{132}$/);
    const parsed = parseMetaAddress(meta);
    expect(toHex(parsed.spendingPublicKey)).toBe(toHex(keys.spendingPublicKey));
    expect(toHex(parsed.viewingPublicKey)).toBe(toHex(keys.viewingPublicKey));
  });

  it("accepts other chain prefixes and bare hex", () => {
    const hex = encodeMetaAddress(keys).slice("st:bnb:".length);
    expect(toHex(parseMetaAddress(`st:eth:${hex}`).viewingPublicKey)).toBe(toHex(keys.viewingPublicKey));
    expect(toHex(parseMetaAddress(hex).spendingPublicKey)).toBe(toHex(keys.spendingPublicKey));
  });

  it("rejects malformed meta-addresses", () => {
    expect(() => parseMetaAddress("st:bnb:0x1234")).toThrow(/length/);
    expect(() => parseMetaAddress("not-an-address")).toThrow(/format/);
    expect(() => parseMetaAddress("st:bnb:0x" + "05" + "00".repeat(65))).toThrow();
  });

  it("address helper agrees with viem", () => {
    expect(addressFromPublicKey(publicKeyOf(identityKey))).toBe(privateKeyToAccount(toHex(identityKey)).address);
  });
});
