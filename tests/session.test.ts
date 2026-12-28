import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recoverMessageAddress } from "viem";
import { identityFromPrivateKey, loadOrCreateIdentity, IDENTITY_FILE } from "../src/lib/kovo/crypto/identity";
import { fromHex, toHex } from "../src/lib/kovo/crypto/keys";
import { createSession, publicSession, revealSpendingKey } from "../src/lib/kovo/session";

const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "kovo-test-"));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const identity = identityFromPrivateKey(fromHex("0x" + "ab".repeat(32)));

describe("ERC-8004 identity wallet", () => {
  it("is created on first run, persisted, and reused", () => {
    const dir = path.join(tmp(), "data");
    const a = loadOrCreateIdentity(dir);
    expect(a.persisted).toBe(true);
    expect(fs.existsSync(path.join(dir, IDENTITY_FILE))).toBe(true);
    const b = loadOrCreateIdentity(dir);
    expect(b.address).toBe(a.address);
  });

  it("is written owner-only (POSIX)", () => {
    if (process.platform === "win32") return;
    const dir = path.join(tmp(), "data");
    loadOrCreateIdentity(dir);
    expect(fs.statSync(path.join(dir, IDENTITY_FILE)).mode & 0o777).toBe(0o600);
  });

  it("falls back to memory and says so when the disk is not writable", () => {
    const blocker = path.join(tmp(), "file-not-dir");
    fs.writeFileSync(blocker, "x");
    const w = loadOrCreateIdentity(path.join(blocker, "data"));
    expect(w.persisted).toBe(false);
    expect(w.warning).toMatch(/in memory/);
  });

  it("rejects a corrupt identity file", () => {
    const dir = tmp();
    const good = loadOrCreateIdentity(dir);
    const file = path.join(dir, IDENTITY_FILE);
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    raw.address = "0x0000000000000000000000000000000000000001";
    fs.writeFileSync(file, JSON.stringify(raw));
    expect(() => loadOrCreateIdentity(dir)).toThrow(/corrupt/);
    expect(good.address).not.toBe(raw.address);
  });

  it("never serializes its private key", () => {
    const json = JSON.stringify(identity);
    expect(json).not.toContain("ab".repeat(32));
    expect(Object.keys(identity)).not.toContain("privateKey");
  });
});

describe("sessions", () => {
  it("Direct mode uses the identity wallet as the payer and signer", async () => {
    const s = createSession({ mode: "direct", identity });
    expect(s.spendingAddress).toBe(identity.address);
    expect(s.identityIsSpender).toBe(true);
    expect(s.announcement).toBeNull();
    const sig = await s.spendingAccount.signMessage({ message: "pay" });
    expect(await recoverMessageAddress({ message: "pay", signature: sig })).toBe(identity.address);
  });

  it("Kovo mode uses a fresh ERC-5564 wallet that is not the identity, and it signs", async () => {
    const s = createSession({ mode: "kovo", identity });
    expect(s.spendingAddress).not.toBe(identity.address);
    expect(s.identityIsSpender).toBe(false);
    expect(s.verification).toEqual({ recoveredKeyMatches: true, viewTagMatches: true });
    expect(s.announcement?.schemeId).toBe(1);
    expect(s.announcement?.stealthAddress).toBe(s.spendingAddress);
    const sig = await s.spendingAccount.signMessage({ message: "pay" });
    expect(await recoverMessageAddress({ message: "pay", signature: sig })).toBe(s.spendingAddress);
  });

  it("each new Kovo session gets a different spending wallet", () => {
    const addrs = new Set(Array.from({ length: 20 }, () => createSession({ mode: "kovo", identity }).spendingAddress));
    expect(addrs.size).toBe(20);
  });

  it("a session label makes the spending wallet stable for that label only", () => {
    const a = createSession({ mode: "kovo", identity, sessionLabel: "agent-session" });
    const b = createSession({ mode: "kovo", identity, sessionLabel: "agent-session" });
    const c = createSession({ mode: "kovo", identity, sessionLabel: "other" });
    expect(a.spendingAddress).toBe(b.spendingAddress);
    expect(c.spendingAddress).not.toBe(a.spendingAddress);
    const other = identityFromPrivateKey(fromHex("0x" + "cd".repeat(32)));
    expect(createSession({ mode: "kovo", identity: other, sessionLabel: "agent-session" }).spendingAddress).not.toBe(
      a.spendingAddress,
    );
  });

  it("never exposes the spending private key unless explicitly unsafe", () => {
    const s = createSession({ mode: "kovo", identity });
    const key = toHex(s.spendingPrivateKey);
    expect(JSON.stringify(s)).not.toContain(key.slice(2));
    expect(JSON.stringify(publicSession(s))).not.toContain(key.slice(2));
    expect(() => revealSpendingKey(s, { unsafe: false })).toThrow(/Refusing/);
    expect(revealSpendingKey(s, { unsafe: true })).toBe(key);
  });
});
