import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bytesToHex } from "@noble/hashes/utils";
import { identityFromPrivateKey } from "../src/lib/kovo/crypto/identity.js";
import { fromHex } from "../src/lib/kovo/crypto/keys.js";
import { createKovoClient, KovoFailClosedError, type KovoClient } from "../src/sdk/index.js";
import { startEcho, startMockBsc, type MockBsc } from "./helpers/mock-bsc.js";

const identity = identityFromPrivateKey(fromHex(`0x${"7c".repeat(32)}`));
let bsc: MockBsc;
let echo: Awaited<ReturnType<typeof startEcho>>;
let kovo: KovoClient;
let down: KovoClient;
const lh = (u: string) => u.replace("127.0.0.1", "localhost");

beforeAll(async () => {
  bsc = await startMockBsc();
  echo = await startEcho();
  const common = { identity, rpcUrl: lh(bsc.mainnetUrl), testnetRpcUrl: lh(bsc.testnetUrl), ipEchoUrl: lh(echo.url) };
  kovo = createKovoClient({ ...common, mode: "kovo", transport: "harness", harnessLatencyMs: [0, 0] });
  down = createKovoClient({ ...common, mode: "kovo", transport: "nym", socks5Url: "socks5h://127.0.0.1:1" });
});
afterAll(async () => {
  await kovo.close();
  await down.close();
  await bsc.close();
  await echo.close();
});

describe("createKovoClient (Kovo mode, explicit harness)", () => {
  it("status() returns the transport state and label", async () => {
    expect(await kovo.status()).toMatchObject({ state: "harness", label: "Local Mixnet Proxy Harness", usable: true, claimsNymExit: false });
  });

  it("deriveStealthWallet() gives a fresh ERC-5564 wallet, stable only with a label, with no keys", () => {
    const a = kovo.deriveStealthWallet();
    const b = kovo.deriveStealthWallet();
    expect(a.spendingAddress).not.toBe(b.spendingAddress);
    expect(a.spendingAddress).not.toBe(identity.address);
    expect(kovo.deriveStealthWallet("agent-session").spendingAddress).toBe(kovo.deriveStealthWallet("agent-session").spendingAddress);
    expect(JSON.stringify(a)).not.toMatch(/privateKey/i);
  });

  it("fetchPaidAlpha() pays with the spending wallet and sends no payment details", async () => {
    const w = kovo.deriveStealthWallet("agent-session");
    const r = await kovo.fetchPaidAlpha();
    expect(r.ok).toBe(true);
    expect(r.receipt!.payer).toBe(w.spendingAddress);
    expect(r.sellerObserved).toMatchObject({ resourceUrl: null, description: null, reason: null, identifyingHeaders: {} });
  });

  it("fetchPaidAlpha() respects the agent's spending cap", async () => {
    const r = await kovo.fetchPaidAlpha(undefined, { maxAmount: 1n });
    expect(r.ok).toBe(false);
    expect(r.failure).toMatch(/exceeds the agent's cap/);
  });

  it("rpc() reads mainnet and testnet through the transport", async () => {
    expect(await kovo.rpc("eth_blockNumber")).toBe("0x2e1a3b0");
    expect(await kovo.rpc("eth_chainId", [], { chain: "testnet" })).toBe("0x61");
  });

  it("submitPrivateSwap() simulates, signs with the spending wallet, and submits a dry run", async () => {
    const w = kovo.deriveStealthWallet("agent-session");
    const r = await kovo.submitPrivateSwap({ amountInWei: 10n ** 15n });
    expect(r.ok).toBe(true);
    expect(r.signedTx.recoveredSigner).toBe(w.spendingAddress);
    expect(r.broadcast).toBe(false);
  });

  it("forward() sends any request through the transport with identifying headers removed", async () => {
    const r = await kovo.forward(lh(echo.url), { headers: { "x-agent-id": "me", "user-agent": "bot", accept: "application/json" } });
    expect(r.status).toBe(200);
    expect(r.removedHeaders).toEqual(expect.arrayContaining(["x-agent-id", "user-agent"]));
  });

  it("identityCheck() reads the identity separately, through the transport", async () => {
    const r = await kovo.identityCheck();
    expect(r).toMatchObject({ ok: true, identityAddress: identity.address, route: "harness" });
  });

  it("runComparison(), runFailClosedKillSwitch(), runProofHarness(), prepareCompliantFunding()", async () => {
    const cmp = await kovo.runComparison();
    expect(cmp.kovo.outcomes.swap.ok && cmp.direct.outcomes.swap.ok).toBe(true);
    expect((await kovo.runFailClosedKillSwitch()).summary).toBe("3/3 refused · 0 direct fallbacks");
    const secrets: Uint8Array[] = [];
    const report = await kovo.runProofHarness({ samples: 1, collectSecrets: secrets });
    expect(report.transport.state).toBe("harness");
    expect(report.chainData.mockData).toBe(true);
    const text = JSON.stringify(report).toLowerCase();
    for (const s of secrets) expect(text).not.toContain(bytesToHex(s));
    expect(kovo.prepareCompliantFunding()).toMatchObject({ simulated: true, depositTxHash: null });
  });
});

describe("createKovoClient when Nym is unreachable", () => {
  it("every method that sends anything throws KovoFailClosedError, and nothing reaches BSC", async () => {
    const before = bsc.requests.length;
    expect((await down.status()).usable).toBe(false);
    for (const p of [
      down.fetchPaidAlpha(),
      down.rpc("eth_blockNumber"),
      down.submitPrivateSwap(),
      down.forward("https://example.invalid/"),
      down.identityCheck(),
    ]) {
      await expect(p).rejects.toBeInstanceOf(KovoFailClosedError);
    }
    expect(bsc.requests.length).toBe(before);
    // Its lost-connection test still runs (in its own isolated scope).
    expect((await down.runFailClosedKillSwitch()).passed).toBe(true);
  });

  it("Direct mode is explicit and labelled, and uses the identity wallet", async () => {
    const d = createKovoClient({ mode: "direct", identity, rpcUrl: bsc.mainnetUrl });
    try {
      expect(await d.status()).toMatchObject({ state: "direct", label: "Direct (no proxy)" });
      expect(d.deriveStealthWallet().spendingAddress).toBe(identity.address);
      expect(await d.rpc("eth_chainId")).toBe("0x38");
    } finally {
      await d.close();
    }
  });
});
