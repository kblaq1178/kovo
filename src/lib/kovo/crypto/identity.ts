import fs from "node:fs";
import path from "node:path";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { addressFromPublicKey, fromHex, publicKeyOf, randomPrivateKey, toHex, type Hex } from "./keys.js";

export const IDENTITY_FILE = "kovo-identity.json";

/**
 * The agent's public ERC-8004 identity wallet. Persistent across runs.
 * The private key is held in a non-enumerable field so it never appears in
 * JSON.stringify, console.log of the object, reports, or API responses.
 */
export interface IdentityWallet {
  readonly address: Hex;
  readonly persisted: boolean;
  readonly storagePath: string | null;
  readonly warning?: string;
  readonly createdAt: string;
  /** viem account for signing (Direct mode only pays/signs with this). */
  readonly account: PrivateKeyAccount;
  /** @internal secret material; not enumerable. */
  readonly privateKey: Uint8Array;
}

interface IdentityFileV1 {
  version: 1;
  kind: "kovo-erc8004-identity";
  address: Hex;
  privateKey: Hex;
  createdAt: string;
}

function build(priv: Uint8Array, opts: { persisted: boolean; storagePath: string | null; createdAt: string; warning?: string }): IdentityWallet {
  const address = addressFromPublicKey(publicKeyOf(priv));
  const account = privateKeyToAccount(toHex(priv));
  if (account.address !== address) throw new Error("identity key derivation mismatch");
  const wallet = {
    address,
    persisted: opts.persisted,
    storagePath: opts.storagePath,
    createdAt: opts.createdAt,
    ...(opts.warning ? { warning: opts.warning } : {}),
  } as IdentityWallet;
  Object.defineProperty(wallet, "account", { value: account, enumerable: false });
  Object.defineProperty(wallet, "privateKey", { value: priv, enumerable: false });
  Object.defineProperty(wallet, "toJSON", { value: () => publicIdentity(wallet), enumerable: false });
  return Object.freeze(wallet);
}

export function publicIdentity(w: IdentityWallet) {
  return {
    address: w.address,
    persisted: w.persisted,
    storagePath: w.storagePath,
    createdAt: w.createdAt,
    ...(w.warning ? { warning: w.warning } : {}),
  };
}

/**
 * Loads the identity wallet from `<dataDir>/kovo-identity.json`, creating it on first run
 * with owner-only permissions. If the disk is not writable, the identity lives in memory
 * for this process only, and `warning` says so.
 */
export function loadOrCreateIdentity(dataDir: string): IdentityWallet {
  const file = path.join(dataDir, IDENTITY_FILE);

  if (fs.existsSync(file)) {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as IdentityFileV1;
    if (raw.kind !== "kovo-erc8004-identity" || raw.version !== 1) {
      throw new Error(`Unrecognized identity file format at ${file}`);
    }
    const priv = fromHex(raw.privateKey);
    const w = build(priv, { persisted: true, storagePath: file, createdAt: raw.createdAt });
    if (w.address.toLowerCase() !== raw.address.toLowerCase()) {
      throw new Error(`Identity file at ${file} is corrupt: stored address does not match key`);
    }
    return w;
  }

  const priv = randomPrivateKey();
  const createdAt = new Date().toISOString();
  try {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const body: IdentityFileV1 = {
      version: 1,
      kind: "kovo-erc8004-identity",
      address: addressFromPublicKey(publicKeyOf(priv)),
      privateKey: toHex(priv),
      createdAt,
    };
    // "wx" = fail if it exists (avoids clobbering a file created concurrently).
    fs.writeFileSync(file, JSON.stringify(body, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    try {
      fs.chmodSync(file, 0o600); // no-op on Windows, where the user profile ACL applies
    } catch {
      /* ignore */
    }
    return build(priv, { persisted: true, storagePath: file, createdAt });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return loadOrCreateIdentity(dataDir);
    return build(priv, {
      persisted: false,
      storagePath: null,
      createdAt,
      warning: `Data directory ${dataDir} is not writable; the identity wallet is kept in memory for this run only.`,
    });
  }
}

/** Creates an identity wallet from a given key, in memory only (tests and isolated scopes). */
export function identityFromPrivateKey(priv: Uint8Array): IdentityWallet {
  return build(priv, { persisted: false, storagePath: null, createdAt: new Date().toISOString() });
}
