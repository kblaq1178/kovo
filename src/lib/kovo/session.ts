import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { IdentityWallet } from "./crypto/identity.js";
import { addressFromPublicKey, deriveScalar, publicKeyOf, toHex, type Hex } from "./crypto/keys.js";
import {
  ERC5564_SCHEME_ID,
  checkStealthAddress,
  computeStealthKey,
  deriveStealthKeys,
  encodeMetaAddress,
  generateStealthAddress,
} from "./crypto/stealth.js";
import { utf8ToBytes } from "@noble/hashes/utils";

export type KovoMode = "direct" | "kovo";

export interface StealthAnnouncement {
  schemeId: typeof ERC5564_SCHEME_ID;
  stealthAddress: Hex;
  ephemeralPublicKey: Hex;
  viewTag: number;
  metadata: Hex;
}

/**
 * One agent session. `spendingWallet` is the address that pays and signs.
 * - direct mode: the public identity wallet itself (the leak Kovo removes)
 * - kovo mode:   a fresh ERC-5564 stealth address recovered from the agent's own keys
 */
export interface KovoSession {
  readonly id: string;
  readonly mode: KovoMode;
  readonly sessionLabel: string | null;
  readonly identityAddress: Hex;
  readonly metaAddress: string;
  readonly spendingAddress: Hex;
  readonly identityIsSpender: boolean;
  readonly announcement: StealthAnnouncement | null;
  readonly verification: { recoveredKeyMatches: boolean; viewTagMatches: boolean } | null;
  readonly createdAt: string;
  /** @internal not enumerable */
  readonly spendingAccount: PrivateKeyAccount;
  /** @internal not enumerable; only exposed through revealSpendingKey(..., { unsafe: true }) */
  readonly spendingPrivateKey: Uint8Array;
}

export interface CreateSessionOptions {
  mode: KovoMode;
  identity: IdentityWallet;
  /** Makes the Kovo-mode spending wallet stable for this label. Omit for a fresh wallet each session. */
  sessionLabel?: string;
}

let counter = 0;
function sessionId(): string {
  counter += 1;
  return `ks_${Date.now().toString(36)}_${counter.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function attachSecrets(s: Omit<KovoSession, "spendingAccount" | "spendingPrivateKey">, priv: Uint8Array): KovoSession {
  const out = { ...s } as KovoSession;
  Object.defineProperty(out, "spendingAccount", { value: privateKeyToAccount(toHex(priv)), enumerable: false });
  Object.defineProperty(out, "spendingPrivateKey", { value: priv, enumerable: false });
  Object.defineProperty(out, "toJSON", { value: () => publicSession(out), enumerable: false });
  return Object.freeze(out);
}

export function createSession(opts: CreateSessionOptions): KovoSession {
  const { identity, mode } = opts;
  const keys = deriveStealthKeys(identity.privateKey);
  const metaAddress = encodeMetaAddress(keys);
  const base = {
    id: sessionId(),
    mode,
    sessionLabel: opts.sessionLabel ?? null,
    identityAddress: identity.address,
    metaAddress,
    createdAt: new Date().toISOString(),
  };

  if (mode === "direct") {
    return attachSecrets(
      { ...base, spendingAddress: identity.address, identityIsSpender: true, announcement: null, verification: null },
      identity.privateKey,
    );
  }

  if (mode !== "kovo") throw new Error(`Unknown mode: ${String(mode)}`);

  const ephemeral =
    opts.sessionLabel !== undefined
      ? deriveScalar("kovo/session-ephemeral/v1", identity.privateKey, utf8ToBytes(opts.sessionLabel))
      : undefined;
  const gen = generateStealthAddress(keys, ephemeral);

  // Recover the key the way a recipient would, and prove it controls the announced address.
  const viewMatch = checkStealthAddress({
    ephemeralPublicKey: gen.ephemeralPublicKey,
    viewingPrivateKey: keys.viewingPrivateKey,
    spendingPublicKey: keys.spendingPublicKey,
    viewTag: gen.viewTag,
    stealthAddress: gen.stealthAddress,
  });
  const stealthPriv = computeStealthKey({
    ephemeralPublicKey: gen.ephemeralPublicKey,
    viewingPrivateKey: keys.viewingPrivateKey,
    spendingPrivateKey: keys.spendingPrivateKey,
  });
  const recoveredAddress = addressFromPublicKey(publicKeyOf(stealthPriv));
  const recoveredKeyMatches = recoveredAddress === gen.stealthAddress;
  const viewTagMatches = viewMatch === gen.stealthAddress;
  if (!recoveredKeyMatches || !viewTagMatches) {
    throw new Error("ERC-5564 verification failed: recovered stealth key does not control the announced address");
  }
  if (gen.stealthAddress.toLowerCase() === identity.address.toLowerCase()) {
    throw new Error("stealth address collided with identity address");
  }

  return attachSecrets(
    {
      ...base,
      spendingAddress: gen.stealthAddress,
      identityIsSpender: false,
      announcement: {
        schemeId: ERC5564_SCHEME_ID,
        stealthAddress: gen.stealthAddress,
        ephemeralPublicKey: gen.ephemeralPublicKey,
        viewTag: gen.viewTag,
        metadata: gen.metadata,
      },
      verification: { recoveredKeyMatches, viewTagMatches },
    },
    stealthPriv,
  );
}

/** Safe-to-display view of a session: never contains private keys. */
export function publicSession(s: KovoSession) {
  return {
    id: s.id,
    mode: s.mode,
    sessionLabel: s.sessionLabel,
    identityAddress: s.identityAddress,
    metaAddress: s.metaAddress,
    spendingAddress: s.spendingAddress,
    identityIsSpender: s.identityIsSpender,
    announcement: s.announcement,
    verification: s.verification,
    createdAt: s.createdAt,
  };
}

/** Returns the spending private key only when explicitly asked with `unsafe: true`. */
export function revealSpendingKey(s: KovoSession, opts: { unsafe: boolean }): Hex {
  if (opts.unsafe !== true) {
    throw new Error("Refusing to reveal the spending private key without an explicit unsafe option");
  }
  return toHex(s.spendingPrivateKey);
}
