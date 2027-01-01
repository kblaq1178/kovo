/**
 * Milestone B: x402 payments settled on chain 97 through KovoX402Settlement. Against the mock chain,
 * which runs the contract's real bytecode in an in-process EVM; nothing reaches a real network.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { concat, getAddress, keccak256, toBytes, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { identityFromPrivateKey } from "../src/lib/kovo/crypto/identity";
import { fromHex } from "../src/lib/kovo/crypto/keys";
import { CONTRACTS, loadConfig } from "../src/lib/kovo/config";
import { renderProofMarkdown } from "../src/lib/kovo/proof-render";
import { X402_SETTLEMENT_RUNTIME_BYTECODE } from "../src/lib/kovo/contracts/x402-settlement";
import { paidDataFlow } from "../src/lib/kovo/flows";
import { SPONSOR_TOPUP_LABEL, TxFailedError, payOnChain, signAndSend } from "../src/lib/kovo/onchain";
import { validateOnchainOffer } from "../src/lib/kovo/paid-data";
import { ALPHA_PATH, AlphaSeller } from "../src/lib/kovo/seller";
import { createSession } from "../src/lib/kovo/session";
import { EgressLedger, KovoFailClosedError, KovoTransport, resolveTransport, type TransportStatus } from "../src/lib/kovo/transport";
import { ONCHAIN_AUTHORIZATION_FIELDS, ONCHAIN_PRICE_WEI, encodeHeaderJson, onchainTerms, resourceCommitment, signPayment, type PaymentChallenge } from "../src/lib/kovo/x402";
import { createKovoClient } from "../src/sdk/index";
import { main } from "../src/cli/index";
import { startEcho, startMockBsc, type MockBsc } from "./helpers/mock-bsc";

/** Test-only key: never holds anything on a real network. */
const SPONSOR_KEY = `0x${"5b".repeat(32)}` as const;
const SPONSOR = privateKeyToAccount(SPONSOR_KEY);
const keyHex = SPONSOR_KEY.slice(2);
const identity = identityFromPrivateKey(fromHex(`0x${"6a".repeat(32)}`));
const lh = (u: string) => u.replace("127.0.0.1", "localhost");
const ONE = 10n ** 18n;
let bsc: MockBsc;
let echo: Awaited<ReturnType<typeof startEcho>>;
let settlement: Address;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kovo-x402-"));

beforeAll(async () => {
  bsc = await startMockBsc();
  echo = await startEcho();
  bsc.balances.set(SPONSOR.address.toLowerCase(), 100n * ONE);
});
afterAll(async () => {
  await bsc.close();
  await echo.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
afterEach(() => vi.unstubAllEnvs());

function stub(env: Record<string, string>) {
  for (const k of ["KOVO_CHAIN", "KOVO_LIVE_TX", "BSC_TESTNET_PRIVATE_KEY", "KOVO_TESTNET_TOPUP_BNB", "KOVO_SWAP_AMOUNT_BNB", "KOVO_X402_RECIPIENT", "KOVO_PUBLIC_BASE_URL", "KOVO_ALPHA_URL", "KOVO_BEP322_URL"]) vi.stubEnv(k, "");
  vi.stubEnv("KOVO_X402_SETTLEMENT_ADDRESS", "none"); // only tests that name a mock-deployed contract settle
  vi.stubEnv("KOVO_TX_POLL_MS", "1");
  vi.stubEnv("BSC_TESTNET_RPC_URL", lh(bsc.testnetUrl));
  vi.stubEnv("KOVO_DATA_DIR", path.join(tmp, "data"));
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
}
function client(env: Record<string, string>) {
  stub(env);
  return createKovoClient({ identity, rpcUrl: lh(bsc.mainnetUrl), testnetRpcUrl: lh(bsc.testnetUrl), ipEchoUrl: lh(echo.url), mode: "kovo", transport: "harness", harnessLatencyMs: [0, 0] });
}
const direct = () => new KovoTransport({ mode: "direct", status: {} as TransportStatus, ledger: new EgressLedger() });
const ctxOf = (t: KovoTransport) => ({ transport: t, mode: "direct" as const, agent: { identityAddress: identity.address }, flow: "paid-data" as const });

describe("deploy-x402", () => {
  it("dry run: estimates the deployment and sends nothing", async () => {
    const mined = bsc.mined.length;
    const k = client({ BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY });
    try {
      const d = await k.deployX402({ live: false });
      expect(d).toMatchObject({ chainId: 97, deployer: SPONSOR.address, broadcast: false, contractAddress: null, txHash: null });
      expect(BigInt(d.gasEstimate)).toBeGreaterThan(0n);
      expect(bsc.mined.length).toBe(mined);
    } finally {
      await k.close();
    }
  });

  it("live: deploys from the testnet sponsor through the transport, waits for the receipt, and checks the code", async () => {
    const k = client({ BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY });
    try {
      const d = await k.deployX402({ live: true });
      expect(d.broadcast).toBe(true);
      expect(d.runtimeMatches).toBe(true);
      settlement = d.contractAddress!;
      expect(d.addressUrl).toBe(`https://testnet.bscscan.com/address/${settlement}`);
      expect(d.explorerUrl).toBe(`https://testnet.bscscan.com/tx/${d.txHash}`);
      const tx = bsc.mined.at(-1)!;
      expect(tx).toMatchObject({ from: SPONSOR.address, to: settlement, chainId: 97, status: "0x1" });
      expect(JSON.stringify(d).toLowerCase()).not.toContain(keyHex);
    } finally {
      await k.close();
    }
  });

  it("the CLI prints the address, its BscScan links and the .env line", async () => {
    const lines: string[] = [];
    const o = vi.spyOn(process.stdout, "write").mockImplementation((x) => (lines.push(String(x)), true));
    const e = vi.spyOn(process.stderr, "write").mockImplementation((x) => (lines.push(String(x)), true));
    try {
      stub({ BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY, KOVO_TRANSPORT: "harness", KOVO_HARNESS_LATENCY_MS: "0", BSC_RPC_URL: lh(bsc.mainnetUrl), IP_ECHO_URL: lh(echo.url) });
      expect(await main(["deploy-x402"])).toBe(0);
      expect(lines.join("")).toMatch(/Dry run: nothing was sent/);
      lines.length = 0;
      expect(await main(["deploy-x402", "--live-tx"])).toBe(0);
      const text = lines.join("");
      expect(text).toMatch(/KovoX402Settlement deployed on BSC Testnet: 0x[0-9a-fA-F]{40}/);
      expect(text).toMatch(/Contract: https:\/\/testnet\.bscscan\.com\/address\/0x[0-9a-fA-F]{40}/);
      expect(text).toMatch(/Deployment: https:\/\/testnet\.bscscan\.com\/tx\/0x[0-9a-f]{64}/);
      expect(text).toMatch(/KOVO_X402_SETTLEMENT_ADDRESS=0x[0-9a-fA-F]{40}/);
      expect(text.toLowerCase()).not.toContain(keyHex);
    } finally {
      o.mockRestore();
      e.mockRestore();
    }
  });
});

describe("AlphaSeller verifies on-chain settlement", () => {
  const recipient = "0x7777777777777777777777777777777777777777" as Address;
  let seller: AlphaSeller;
  let payer: ReturnType<typeof privateKeyToAccount>;
  beforeAll(() => {
    seller = new AlphaSeller({ onchain: { settlementContract: settlement, rpcUrl: lh(bsc.testnetUrl), recipient, receiptAttempts: 1 } });
    payer = privateKeyToAccount(generatePrivateKey());
    bsc.balances.set(payer.address.toLowerCase(), ONE);
  });
  async function challenge(s = seller): Promise<PaymentChallenge> {
    const r = await s.handle({ method: "GET", path: ALPHA_PATH, headers: {} });
    expect(r.status).toBe(402);
    return JSON.parse(r.body).challenge as PaymentChallenge;
  }
  const authFor = async (c: PaymentChallenge, txHash: Hex, who = payer) => ({
    scheme: "eip712", payer: who.address, signature: await signPayment(who, onchainTerms(c.onchain!, c.nonce, c.expiry, c.resource)), nonce: c.nonce, expiry: c.expiry, mac: c.onchain!.mac, txHash,
  });
  const submit = async (auth: object, s = seller) => {
    const r = await s.handle({ method: "GET", path: ALPHA_PATH, headers: { "x-payment": encodeHeaderJson(auth) } });
    return { status: r.status, body: JSON.parse(r.body) };
  };
  const payFor = (c: PaymentChallenge, over: Partial<{ amountWei: bigint; nonce: Hex; expiry: number; recipient: Address; from: ReturnType<typeof privateKeyToAccount>; commitment: Hex }> = {}) =>
    payOnChain(ctxOf(direct()), lh(bsc.testnetUrl), over.from ?? payer, {
      settlementContract: settlement, recipient: over.recipient ?? recipient, amountWei: over.amountWei ?? ONCHAIN_PRICE_WEI, nonce: over.nonce ?? c.nonce, expiry: over.expiry ?? c.expiry, resourceCommitment: over.commitment ?? resourceCommitment(c.resource, c.nonce, c.onchain!.mac),
    }, { pollMs: 1 });

  it("offers native tBNB on chain 97 through the contract, alongside the unchanged signed terms", async () => {
    const c = await challenge();
    expect(c).toMatchObject({ chainId: 56, token: "0x55d398326f99059fF775485246999027B3197955" });
    expect(c.onchain).toMatchObject({ chainId: 97, token: "0x0000000000000000000000000000000000000000", amount: "100000000000000", recipient, settlementContract: settlement });
  });

  it("accepts a mined pay() that matches payer, recipient, amount, nonce and resource, and returns an on-chain receipt", async () => {
    const c = await challenge();
    const tx = await payFor(c);
    const r = await submit(await authFor(c, tx.txHash));
    expect(r.status).toBe(200);
    expect(r.body.receipt).toMatchObject({ settlement: "onchain-bsc-testnet", verified: true, payer: payer.address, recipient, amount: "100000000000000", chainId: 97, txHash: tx.txHash, blockNumber: tx.blockNumber, explorerUrl: `https://testnet.bscscan.com/tx/${tx.txHash}`, note: "Settled on BSC Testnet and mined." });
    expect(r.body.observed.authorizationFields).toEqual([...ONCHAIN_AUTHORIZATION_FIELDS]);
    // The same authorization again is refused.
    expect((await submit(await authFor(c, tx.txHash))).body.error).toBe("nonce-reused");
  });

  it("rejects a forged txHash, a wrong amount, a wrong nonce, another payer, a reverted payment and the wrong contract", async () => {
    let c = await challenge();
    expect((await submit(await authFor(c, keccak256(toBytes("forged"))))).body.error).toBe("tx-not-found");

    c = await challenge();
    expect((await submit(await authFor(c, (await payFor(c, { amountWei: ONCHAIN_PRICE_WEI / 2n })).txHash))).body.error).toBe("settlement-mismatch");

    c = await challenge();
    expect((await submit(await authFor(c, (await payFor(c, { nonce: keccak256(toBytes("other nonce")) })).txHash))).body.error).toBe("settlement-mismatch");

    c = await challenge();
    const someoneElse = privateKeyToAccount(generatePrivateKey());
    bsc.balances.set(someoneElse.address.toLowerCase(), ONE);
    expect((await submit(await authFor(c, (await payFor(c, { from: someoneElse })).txHash))).body.error).toBe("settlement-mismatch");

    c = await challenge();
    const reverted = await payFor(c, { expiry: 1 }).catch((e: TxFailedError) => e);
    expect(reverted).toBeInstanceOf(TxFailedError);
    expect((await submit(await authFor(c, (reverted as TxFailedError).txHash!))).body.error).toBe("tx-reverted");

    c = await challenge();
    const elsewhere = await signAndSend(ctxOf(direct()), lh(bsc.testnetUrl), payer, { to: recipient, value: ONCHAIN_PRICE_WEI, gas: 21_000n, label: "plain transfer" }, { pollMs: 1 });
    expect((await submit(await authFor(c, elsewhere.record.txHash))).body.error).toBe("tx-wrong-contract");
  });

  it("records a salted resource commitment: not reproducible from public data, and an unsalted one is rejected", async () => {
    const c = await challenge();
    const tx = await payFor(c);
    const mined = bsc.mined.find((m) => m.hash === tx.txHash)!;
    const receipt = await (await fetch(lh(bsc.testnetUrl), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [tx.txHash] }) })).json() as { result: { logs: { data: string; topics: string[] }[] } };
    const log = receipt.result.logs[0]!;
    const onChain = `0x${log.data.slice(66, 130)}`;
    expect(onChain).toBe(resourceCommitment(c.resource, c.nonce, c.onchain!.mac));
    // What an observer could compute from public data (the path, and the nonce in the log) does not match.
    expect(onChain).not.toBe(keccak256(toBytes(c.resource)));
    expect(onChain).not.toBe(keccak256(concat([toBytes(c.resource), c.nonce])));
    expect(log.topics[3]).toBe(c.nonce);
    // The salt (the offer MAC) appears nowhere on chain.
    const salt = c.onchain!.mac.slice(2).toLowerCase();
    expect(mined.data.toLowerCase()).not.toContain(salt);
    expect(JSON.stringify(log).toLowerCase()).not.toContain(salt);
    expect((await submit(await authFor(c, tx.txHash))).status).toBe(200);

    const c2 = await challenge();
    const unsalted = await payFor(c2, { commitment: keccak256(concat([toBytes(c2.resource), c2.nonce])) });
    expect((await submit(await authFor(c2, unsalted.txHash))).body.error).toBe("settlement-mismatch");
  });

  it("refuses a txHash when it offers no on-chain settlement", async () => {
    const plain = new AlphaSeller();
    const r = await plain.handle({ method: "GET", path: ALPHA_PATH, headers: {} });
    const c = JSON.parse(r.body).challenge as PaymentChallenge;
    expect(c.onchain).toBeUndefined();
    const auth = { scheme: "eip712", payer: payer.address, signature: await signPayment(payer, c), nonce: c.nonce, expiry: c.expiry, mac: c.mac, txHash: keccak256(toBytes("x")) };
    expect((await submit(auth, plain)).body.error).toBe("onchain-not-offered");
  });
});

describe("live session: one top-up, on-chain payment, then the swap", () => {
  it("the same fresh spending wallet pays Flow 1 on chain and swaps in Flow 3, after a single top-up and announce", async () => {
    const minedBefore = bsc.mined.length;
    const k = client({ BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY, KOVO_LIVE_TX: "1", KOVO_X402_SETTLEMENT_ADDRESS: settlement });
    try {
      const cmp = await k.runComparison();
      const wallet = cmp.kovo.walletUsed;
      const paid = cmp.kovo.outcomes["paid-data"].data!;
      expect(cmp.kovo.outcomes["paid-data"].ok).toBe(true);
      expect(paid.receipt).toMatchObject({ settlement: "onchain-bsc-testnet", payer: wallet, txHash: paid.settlement!.txHash });
      expect(paid.note).toBe("Settled on BSC Testnet and mined.");
      expect(paid.sellerObserved).toMatchObject({ resourceUrl: null, description: null, reason: null, identifyingHeaders: {}, authorizationFields: [...ONCHAIN_AUTHORIZATION_FIELDS], embeddedChallenge: false });
      expect(cmp.kovo.outcomes.swap.ok).toBe(true);

      const mined = bsc.mined.slice(minedBefore);
      expect(mined.map((m) => m.to)).toEqual([wallet, getAddress(CONTRACTS.erc5564Announcer), settlement, getAddress(CONTRACTS.pancakeV2Router[97])]);
      expect(mined.filter((m) => m.from === SPONSOR.address && m.to === wallet)).toHaveLength(1);
      expect(mined[0]!.value).toBe(2n * 10n ** 15n); // 0.002 tBNB covers the payment, the swap and gas
      expect(mined[2]).toMatchObject({ from: wallet, value: ONCHAIN_PRICE_WEI, status: "0x1" });
      expect(mined[3]).toMatchObject({ from: wallet, status: "0x1" });
      expect(cmp.kovo.outcomes.swap.data!.live!.topUp!.label).toBe(SPONSOR_TOPUP_LABEL);

      // Without Kovo stays signed but not settled: the identity spends nothing.
      expect(cmp.direct.outcomes["paid-data"].data).toMatchObject({ settlement: null, receipt: { settlement: "signed-authorization" } });
      expect(mined.some((m) => m.from === identity.address)).toBe(false);
      expect(cmp.changes.find((c) => c.detail === "Payment")!.withKovo).toBe(`settled on BSC Testnet: ${paid.settlement!.txHash}`);
      expect(JSON.stringify(cmp, (_k, v) => (typeof v === "bigint" ? v.toString() : v)).toLowerCase()).not.toContain(keyHex);
    } finally {
      await k.close();
    }
  });

  it("the live report records the settlement, allows txHash only then, and holds no key", async () => {
    const k = client({ BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY, KOVO_LIVE_TX: "1", KOVO_X402_SETTLEMENT_ADDRESS: settlement });
    try {
      const secrets: Uint8Array[] = [];
      const report = await k.runProofHarness({ samples: 1, collectSecrets: secrets });
      expect(report.summary.find((c) => c.name === "Payment settled on BSC Testnet (live runs only)")!.pass).toBe(true);
      expect(report.part3_bypassPrevention.metadataLeakCheck.find((c) => c.name.startsWith("Payment authorization carried only"))!.pass).toBe(true);
      expect(report.part2_sourceIp.evidence.paidData.kovo).toMatchObject({ settlement: "settled on BSC Testnet and mined (KovoX402Settlement)" });
      expect(report.part2_sourceIp.evidence.paidData.kovo!.settlementExplorerUrl).toMatch(/^https:\/\/testnet\.bscscan\.com\/tx\/0x[0-9a-f]{64}$/);
      expect(report.limits.join(" ")).toMatch(/x402 payment was settled on BSC Testnet \(0\.0001 tBNB/);
      expect(report.limits).not.toContain("Payments are signed but not settled: no tokens move.");
      expect(JSON.stringify(report).toLowerCase()).not.toContain(keyHex);
    } finally {
      await k.close();
    }
  });

  it("the live report times every transaction, the payment included, and lists the seller's receipt check", async () => {
    const k = client({ BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY, KOVO_LIVE_TX: "1", KOVO_X402_SETTLEMENT_ADDRESS: settlement });
    try {
      const report = await k.runProofHarness({ samples: 2 });
      const onchain = report.part4_latency.onchain!;
      expect(onchain.map((t) => t.tx)).toEqual([
        "Testnet sponsor top-up (temporary until Privacy Pools)",
        "ERC-5564 announce",
        "x402 payment (KovoX402Settlement.pay)",
        "PancakeSwap V2 swapExactETHForTokens",
      ]);
      for (const t of onchain) {
        expect(t.direct).toBeNull(); // no on-chain baseline: the public identity never spends
        expect(t.kovo!.samples).toBe(2); // one transaction of each kind per sample session
        expect(t.kovo!.p50Ms).toBeGreaterThanOrEqual(0);
      }
      expect(report.part4_latency.notes!.join(" ")).toMatch(/not like for like/);
      expect(report.part1_outboundFlows.clearnetExceptions.map((e) => e.name)).toContain("Seller's on-chain receipt check");
      const md = renderProofMarkdown(report);
      expect(md).toContain("x402 payment (KovoX402Settlement.pay)");
      expect(md).toContain("not sent (no on-chain baseline)");
    } finally {
      await k.close();
    }
  });

  it("a dry-run report has no on-chain latency and no seller receipt exception", async () => {
    const k = client({ KOVO_X402_SETTLEMENT_ADDRESS: settlement });
    try {
      const report = await k.runProofHarness({ samples: 1 });
      expect(report.part4_latency.onchain).toBeUndefined();
      expect(report.part4_latency.notes).toBeUndefined();
      expect(report.part1_outboundFlows.clearnetExceptions.map((e) => e.name)).not.toContain("Seller's on-chain receipt check");
    } finally {
      await k.close();
    }
  });

  it("uses the deployed contract by default, an override, or none; the top-up is 0.002 tBNB either way", () => {
    expect(CONTRACTS.x402Settlement[97]).toBe("0x28c7486AcbfA3a555f183A5E5a74Cc4D3F7EdaAA");
    expect(loadConfig({}).x402SettlementAddress).toBe("0x28c7486AcbfA3a555f183A5E5a74Cc4D3F7EdaAA");
    expect(loadConfig({ KOVO_X402_SETTLEMENT_ADDRESS: "0x1111111111111111111111111111111111111111" }).x402SettlementAddress).toBe("0x1111111111111111111111111111111111111111");
    expect(loadConfig({ KOVO_X402_SETTLEMENT_ADDRESS: "none" }).x402SettlementAddress).toBeUndefined();
    expect(loadConfig({ KOVO_X402_SETTLEMENT_ADDRESS: "OFF" }).x402SettlementAddress).toBeUndefined();
    expect(loadConfig({}).testnetTopUpWei).toBe(2n * 10n ** 15n);
    expect(loadConfig({ KOVO_X402_SETTLEMENT_ADDRESS: "0x1111111111111111111111111111111111111111" }).testnetTopUpWei).toBe(2n * 10n ** 15n);
    expect(() => loadConfig({ KOVO_X402_SETTLEMENT_ADDRESS: "nope" })).toThrow(/KOVO_X402_SETTLEMENT_ADDRESS must be a 0x-prefixed 20-byte address/);
  });

  it("the agent refuses a challenge that names another settlement contract, or asks too much", () => {
    const base = { scheme: "eip712", recipient: identity.address, token: identity.address, amount: "1", nonce: keccak256(toBytes("n")), expiry: Math.floor(Date.now() / 1000) + 60, chainId: 56, resource: ALPHA_PATH, description: "", reason: "", mac: "0x00" } as PaymentChallenge;
    const offer = { chainId: 97 as const, token: "0x0000000000000000000000000000000000000000" as const, amount: "100000000000000", recipient: identity.address, settlementContract: settlement, mac: "0x00" as Hex };
    const o = { rpc: ctxOf(direct()), rpcUrl: "", settlementContract: settlement, ensureFunded: async () => {} };
    expect(validateOnchainOffer({ ...base, onchain: offer }, o, Date.now())).toBeNull();
    expect(validateOnchainOffer({ ...base, onchain: { ...offer, settlementContract: "0x1111111111111111111111111111111111111111" } }, o, Date.now())).toMatch(/different settlement contract/);
    expect(validateOnchainOffer({ ...base, onchain: { ...offer, amount: (10n ** 16n).toString() } }, o, Date.now())).toMatch(/exceeds the agent's cap/);
  });

  it("with Nym down, the live on-chain payment is stopped before anything is sent (fail closed)", async () => {
    const before = bsc.requests.length;
    const r = await resolveTransport({ selection: "nym", socks5Url: "socks5h://127.0.0.1:1", requireLiveNym: false, ipEchoUrl: lh(echo.url) });
    const t = new KovoTransport({ mode: "kovo", status: r.status, ledger: r.ledger });
    const c = {
      transport: t,
      session: createSession({ mode: "kovo", identity }),
      urls: { alphaUrl: "http://localhost:9/api/v1/alpha", rpcUrl: lh(bsc.mainnetUrl), testnetRpcUrl: lh(bsc.testnetUrl), bep322Url: "http://localhost:9/api/v1/bep322", ipEchoUrl: lh(echo.url), tradeChain: "bsc-testnet" as const },
      live: { sponsor: SPONSOR, topUpWei: 25n * 10n ** 14n },
      x402Settlement: settlement,
    };
    await expect(t.guard(() => paidDataFlow(c))).rejects.toBeInstanceOf(KovoFailClosedError);
    expect(bsc.requests.length).toBe(before);
    expect(r.ledger.records.filter((x) => x.route === "clearnet")).toHaveLength(0);
  });
});

it("the runtime bytecode at the mock deployment equals the artifact", async () => {
  const res = await fetch(lh(bsc.testnetUrl), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getCode", params: [settlement, "latest"] }) });
  expect(((await res.json()) as { result: string }).result).toBe(X402_SETTLEMENT_RUNTIME_BYTECODE);
});

it("website: a live run with the settlement contract reports the settled payment and four transactions in order", async () => {
  const { startDemoServer } = await import("../src/lib/kovo/demo-server");
  stub({ KOVO_TRANSPORT: "harness", KOVO_HARNESS_LATENCY_MS: "0", KOVO_LIVE_TX: "1", BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY, KOVO_X402_SETTLEMENT_ADDRESS: settlement, BSC_RPC_URL: lh(bsc.mainnetUrl), IP_ECHO_URL: lh(echo.url), KOVO_LIVE_TX_COOLDOWN_SECONDS: "0" });
  (globalThis as { __kovoSite?: object }).__kovoSite = {};
  const site = await import("../src/server/site");
  // The website's own seller serves Flow 1, as in production; the demo server only stands in for its origin.
  const seller = site.seller();
  const demo = await startDemoServer({ seller });
  try {
    expect(seller.onchain?.settlementContract).toBe(settlement);
    const snap = await site.runDemo(demo.baseUrl, { fresh: true, live: true });
    expect(snap.kovo.payment).toMatchObject({ settled: true, note: "Settled on BSC Testnet and mined." });
    expect(snap.kovo.payment!.explorerUrl).toBe(`https://testnet.bscscan.com/tx/${snap.kovo.payment!.txHash}`);
    expect(snap.kovo.trade!.txs.map((t) => t.label)).toEqual([SPONSOR_TOPUP_LABEL, "ERC-5564 announce", "x402 payment (KovoX402Settlement.pay)", "PancakeSwap V2 swapExactETHForTokens"]);
    expect(snap.direct.payment).toMatchObject({ settled: false, note: "Payments are signed but not settled.", txHash: null });
    expect(snap.changes.map((c) => c.detail)).toEqual(expect.arrayContaining(["Payment", "Trade"]));
    expect(JSON.stringify(snap).toLowerCase()).not.toContain(keyHex);
  } finally {
    await demo.close();
    (globalThis as { __kovoSite?: object }).__kovoSite = {};
  }
});
