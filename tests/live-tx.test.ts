/**
 * Milestone A: real BSC Testnet transactions (against the local mock chain; nothing here reaches a
 * real network). Config, chain 97 encoding and signing, the live trade with its sponsor top-up and
 * ERC-5564 announce, ERC-8004 registration, fail-closed broadcasting, and that the sponsor key never
 * appears in any output.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodeFunctionData, getAddress, keccak256, parseTransaction, type Hex, type TransactionSerialized } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CONTRACTS, loadConfig, loadTestnetSponsor } from "../src/lib/kovo/config";
import { identityFromPrivateKey } from "../src/lib/kovo/crypto/identity";
import { fromHex } from "../src/lib/kovo/crypto/keys";
import { ERC5564_ANNOUNCER_ABI, SPONSOR_TOPUP_LABEL, registerIdentity } from "../src/lib/kovo/onchain";
import { PANCAKE_V2_ROUTER_ABI } from "../src/lib/kovo/rpc";
import { prepareProofReport } from "../src/lib/kovo/proof-render";
import { KovoConfigError, KovoFailClosedError, KovoTransport, EgressLedger, LocalMixnetHarness, resolveTransport, type TransportStatus } from "../src/lib/kovo/transport";
import { createKovoClient } from "../src/sdk/index";
import { main } from "../src/cli/index";
import { MOCK_AGENT_ID, startEcho, startMockBsc, type MockBsc } from "./helpers/mock-bsc";

/** Test-only keys. They never hold anything on a real network. */
const SPONSOR_KEY = `0x${"5b".repeat(32)}` as const;
const SPONSOR = privateKeyToAccount(SPONSOR_KEY);
const identity = identityFromPrivateKey(fromHex(`0x${"3d".repeat(32)}`));
const lh = (u: string) => u.replace("127.0.0.1", "localhost");
const ONE_BNB = 10n ** 18n;

let bsc: MockBsc;
let echo: Awaited<ReturnType<typeof startEcho>>;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kovo-live-tx-"));
const keyHex = SPONSOR_KEY.slice(2);

beforeAll(async () => {
  bsc = await startMockBsc();
  echo = await startEcho();
});
afterAll(async () => {
  await bsc.close();
  await echo.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
afterEach(() => vi.unstubAllEnvs());

/** A Kovo client on the labelled harness, reading KOVO_* settings from the stubbed environment. */
function client(env: Record<string, string>, extra: Parameters<typeof createKovoClient>[0] = {}) {
  for (const k of ["KOVO_CHAIN", "KOVO_LIVE_TX", "BSC_TESTNET_PRIVATE_KEY", "KOVO_TESTNET_TOPUP_BNB", "KOVO_SWAP_AMOUNT_BNB"]) vi.stubEnv(k, "");
  vi.stubEnv("KOVO_TX_POLL_MS", "1");
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  vi.stubEnv("KOVO_DATA_DIR", path.join(tmp, "data"));
  return createKovoClient({
    identity,
    rpcUrl: lh(bsc.mainnetUrl),
    testnetRpcUrl: lh(bsc.testnetUrl),
    ipEchoUrl: lh(echo.url),
    mode: "kovo",
    transport: "harness",
    harnessLatencyMs: [0, 0],
    ...extra,
  });
}
const sent = () => bsc.requests.filter((r) => r.method === "eth_sendRawTransaction").length;

describe("config: KOVO_CHAIN, KOVO_LIVE_TX, BSC_TESTNET_PRIVATE_KEY", () => {
  it("defaults to BSC Testnet, dry run, 0.002 tBNB top-up and a 0.0005 tBNB trade", () => {
    const c = loadConfig({});
    expect(c).toMatchObject({ chain: "bsc-testnet", liveTx: false, testnetSponsorConfigured: false, testnetTopUpWei: 2n * 10n ** 15n, swapAmountWei: 5n * 10n ** 14n });
    expect(loadConfig({ KOVO_CHAIN: "bsc-mainnet" })).toMatchObject({ chain: "bsc-mainnet", swapAmountWei: 10n ** 15n });
    expect(() => loadConfig({ KOVO_CHAIN: "ethereum" })).toThrow(KovoConfigError);
  });

  it("KOVO_LIVE_TX=1 without a key fails with a clear message; KOVO_LIVE_TX=0 never needs one", () => {
    expect(() => loadConfig({ KOVO_LIVE_TX: "1" })).toThrow(/KOVO_LIVE_TX=1 needs a funded BSC Testnet key: set BSC_TESTNET_PRIVATE_KEY/);
    expect(() => loadConfig({ KOVO_LIVE_TX: "1" })).toThrow(KovoConfigError);
    expect(loadConfig({ KOVO_LIVE_TX: "0" }).liveTx).toBe(false);
    expect(() => loadConfig({ KOVO_LIVE_TX: "1", KOVO_CHAIN: "bsc-mainnet", BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY })).toThrow(/BSC Testnet only/);
  });

  it("never puts the key on the config object or in an error message", () => {
    const c = loadConfig({ BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY, KOVO_LIVE_TX: "1" });
    expect(c.testnetSponsorConfigured).toBe(true);
    const asText = JSON.stringify(c, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) + JSON.stringify({ ...c }, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    expect(asText.toLowerCase()).not.toContain(keyHex);
    const bad = "zz" + keyHex.slice(2);
    let msg = "";
    try { loadConfig({ BSC_TESTNET_PRIVATE_KEY: bad }); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/not a 32-byte hex private key/);
    expect(msg).not.toContain(bad.slice(4, 20));
  });

  it("loads the sponsor without exposing the key in its enumerable fields or JSON", () => {
    const s = loadTestnetSponsor({ BSC_TESTNET_PRIVATE_KEY: keyHex })!;
    expect(s.account.address).toBe(SPONSOR.address);
    expect(JSON.stringify(s)).toBe(JSON.stringify({ address: SPONSOR.address }));
    expect(JSON.stringify({ ...s })).not.toContain(keyHex);
    expect(Object.keys(s)).toEqual(["account"]);
    expect(Buffer.from(s.secretForLeakCheck).toString("hex")).toBe(keyHex);
    expect(loadTestnetSponsor({})).toBeNull();
  });
});

describe("chain 97 trade, dry run (KOVO_LIVE_TX=0)", () => {
  it("quotes, simulates and signs the WBNB -> BUSD swap for chain 97 on the testnet RPC, and sends nothing", async () => {
    const before = sent();
    const k = client({ BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY, KOVO_LIVE_TX: "0" });
    try {
      const cmp = await k.runComparison();
      const s = cmp.kovo.outcomes.swap.data!;
      expect(cmp.kovo.outcomes.swap.ok).toBe(true);
      expect(s).toMatchObject({ chainId: 97, router: getAddress(CONTRACTS.pancakeV2Router[97]), amountInWei: (5n * 10n ** 14n).toString(), broadcast: false, note: "Signed dry run, not broadcast.", txHash: null, live: null });
      expect(s.path).toEqual([getAddress(CONTRACTS.wbnb[97]), getAddress(CONTRACTS.busdTestnet)]);
      const tx = parseTransaction(s.signedTx.raw as TransactionSerialized);
      expect(tx).toMatchObject({ type: "legacy", chainId: 97, value: 5n * 10n ** 14n });
      expect(getAddress(tx.to!)).toBe(getAddress(CONTRACTS.pancakeV2Router[97]));
      const { functionName, args } = decodeFunctionData({ abi: PANCAKE_V2_ROUTER_ABI, data: tx.data! });
      expect(functionName).toBe("swapExactETHForTokens");
      expect(args![2]).toBe(cmp.kovo.walletUsed);
      expect(s.signedTx.recoveredSigner).toBe(cmp.kovo.walletUsed);
      expect(sent()).toBe(before);
      expect(bsc.requests.some((r) => r.chain === "testnet" && r.method === "eth_call")).toBe(true);
    } finally {
      await k.close();
    }
  });

  it("a key alone does not turn live transactions on", () => {
    const c = loadConfig({ BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY });
    expect(c.liveTx).toBe(false);
  });

  it("--live-tx without a key is refused before anything runs", () => {
    expect(() => client({}, { liveTx: true })).toThrow(/needs a funded BSC Testnet key/);
  });
});

describe("chain 97 trade, live (KOVO_LIVE_TX=1, mock chain)", () => {
  it("tops up the stealth wallet, announces it, broadcasts the signed swap and waits for the receipt, all through the transport", async () => {
    bsc.balances.set(SPONSOR.address.toLowerCase(), 10n * ONE_BNB);
    const minedBefore = bsc.mined.length;
    const k = client({ BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY, KOVO_LIVE_TX: "1" });
    try {
      const cmp = await k.runComparison();
      const s = cmp.kovo.outcomes.swap.data!;
      const wallet = cmp.kovo.walletUsed;
      expect(cmp.kovo.outcomes.swap.ok).toBe(true);
      expect(s.broadcast).toBe(true);
      expect(s.note).toBe("Broadcast on BSC Testnet and mined.");
      expect(s.explorerUrl).toBe(`https://testnet.bscscan.com/tx/${s.txHash}`);
      expect(s.txHash).toBe(keccak256(s.signedTx.raw!));
      expect(s.blockNumber).toBeGreaterThan(0);
      expect(s.gasUsed).toBe("120000");

      const mined = bsc.mined.slice(minedBefore);
      expect(mined.map((m) => m.to)).toEqual([wallet, getAddress(CONTRACTS.erc5564Announcer), getAddress(CONTRACTS.pancakeV2Router[97])]);
      expect(mined.every((m) => m.chain === "testnet" && m.chainId === 97 && m.status === "0x1")).toBe(true);

      // 1. Sponsor top-up, labelled as temporary until Privacy Pools.
      expect(mined[0]).toMatchObject({ from: SPONSOR.address, value: 2n * 10n ** 15n });
      expect(s.live!.topUp).toMatchObject({ label: SPONSOR_TOPUP_LABEL, from: SPONSOR.address, to: wallet, valueWei: (2n * 10n ** 15n).toString() });
      expect(SPONSOR_TOPUP_LABEL).toBe("Testnet sponsor top-up (temporary until Privacy Pools)");
      // 2. ERC-5564 announce of this session's stealth address.
      const ann = decodeFunctionData({ abi: ERC5564_ANNOUNCER_ABI, data: mined[1]!.data });
      const a = cmp.kovo.session.announcement!;
      expect(ann.args).toEqual([1n, getAddress(a.stealthAddress), a.ephemeralPublicKey, a.metadata]);
      expect(mined[1]!.from).toBe(SPONSOR.address);
      expect(s.live!.announce!.explorerUrl).toBe(`https://testnet.bscscan.com/tx/${mined[1]!.hash}`);
      // 3. The swap, signed by the spending wallet, never the identity or the sponsor.
      expect(mined[2]).toMatchObject({ from: wallet, value: 5n * 10n ** 14n });
      expect(wallet).not.toBe(identity.address);
      expect(s.simulation.balanceOverrideUsed).toBe(false);

      // Without Kovo stays a signed dry run: the identity spends nothing.
      expect(cmp.direct.outcomes.swap.data).toMatchObject({ broadcast: false, live: null });
      expect(mined.some((m) => m.from === identity.address)).toBe(false);

      // The Trade row appears only for live runs.
      expect(cmp.changes.find((c) => c.detail === "Trade")!.withKovo).toBe(`broadcast on BSC Testnet: ${s.txHash}`);
      // The key is nowhere in the result.
      expect(JSON.stringify(cmp, (_k, v) => (typeof v === "bigint" ? v.toString() : v)).toLowerCase()).not.toContain(keyHex);
    } finally {
      await k.close();
    }
  });

  it("every live request in Kovo mode went through the proxy: no clearnet record, no direct attempt", async () => {
    bsc.balances.set(SPONSOR.address.toLowerCase(), 10n * ONE_BNB);
    vi.stubEnv("BSC_TESTNET_PRIVATE_KEY", SPONSOR_KEY);
    const harness = new LocalMixnetHarness({ latencyMs: [0, 0] });
    await harness.start();
    const r = await resolveTransport({ selection: "harness", socks5Url: "", requireLiveNym: false, ipEchoUrl: lh(echo.url), harness });
    const t = new KovoTransport({ mode: "kovo", status: r.status, ledger: new EgressLedger() });
    const { runSwapDryRun } = await import("../src/lib/kovo/swap");
    const { createSession } = await import("../src/lib/kovo/session");
    const session = createSession({ mode: "kovo", identity });
    try {
      const s = await t.guard(() =>
        runSwapDryRun({ transport: t, mode: "kovo", agent: { identityAddress: identity.address }, flow: "swap" }, {
          rpcUrl: lh(bsc.testnetUrl), bep322Url: "http://localhost:1/unused", account: session.spendingAccount, chainId: 97,
          live: { sponsor: SPONSOR, topUpWei: 2n * 10n ** 15n, announcement: session.announcement, tx: { pollMs: 1 } },
        }),
      );
      expect(s.broadcast).toBe(true);
      const purposes = t.ledger.records.map((x) => x.purpose);
      expect(purposes.filter((p) => p === "eth_sendRawTransaction")).toHaveLength(3);
      expect(purposes).toContain("eth_getTransactionReceipt");
      expect(t.ledger.records.every((x) => x.route !== "clearnet")).toBe(true);
      expect(t.ledger.directEgressAttemptsInKovoMode).toBe(0);
    } finally {
      await harness.stop();
    }
  });

  it("with Nym down, the live trade is stopped before anything is broadcast (fail closed, no direct fallback)", async () => {
    const before = bsc.requests.length;
    const r = await resolveTransport({ selection: "nym", socks5Url: "socks5h://127.0.0.1:1", requireLiveNym: false, ipEchoUrl: lh(echo.url) });
    const t = new KovoTransport({ mode: "kovo", status: r.status, ledger: r.ledger });
    const { runSwapDryRun } = await import("../src/lib/kovo/swap");
    const { createSession } = await import("../src/lib/kovo/session");
    const session = createSession({ mode: "kovo", identity });
    const e = await t
      .guard(() =>
        runSwapDryRun({ transport: t, mode: "kovo", agent: { identityAddress: identity.address }, flow: "swap" }, {
          rpcUrl: lh(bsc.testnetUrl), bep322Url: "http://localhost:1/unused", account: session.spendingAccount, chainId: 97,
          live: { sponsor: SPONSOR, topUpWei: 2n * 10n ** 15n, announcement: session.announcement },
        }),
      )
      .catch((x) => x);
    expect(e).toBeInstanceOf(KovoFailClosedError);
    expect(bsc.requests.length).toBe(before);
    expect(r.ledger.records.filter((x) => x.route === "clearnet")).toHaveLength(0);
  });

  it("a reverted swap (status 0x0) is reported as a failure, not as broadcast", async () => {
    bsc.balances.set(SPONSOR.address.toLowerCase(), 10n * ONE_BNB);
    bsc.revertTo = getAddress(CONTRACTS.pancakeV2Router[97]);
    const k = client({ BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY, KOVO_LIVE_TX: "1" });
    try {
      const cmp = await k.runComparison();
      const s = cmp.kovo.outcomes.swap.data!;
      expect(cmp.kovo.outcomes.swap.ok).toBe(false);
      expect(s.broadcast).toBe(false);
      expect(s.failure).toMatch(/^Broadcast failed: Transaction 0x[0-9a-f]{64} reverted \(status 0x0\)/);
    } finally {
      bsc.revertTo = null;
      await k.close();
    }
  });

  it("a live proof report links every transaction, says the trade was broadcast, and holds no key", async () => {
    bsc.balances.set(SPONSOR.address.toLowerCase(), 10n * ONE_BNB);
    const k = client({ BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY, KOVO_LIVE_TX: "1" });
    try {
      const secrets: Uint8Array[] = [];
      const report = await k.runProofHarness({ samples: 1, collectSecrets: secrets });
      expect(secrets.some((x) => Buffer.from(x).toString("hex") === keyHex)).toBe(true);
      const ev = report.part2_sourceIp.evidence.swap.kovo!;
      expect(ev).toMatchObject({ broadcast: true, chainId: 97, note: "Broadcast on BSC Testnet and mined." });
      expect(ev.onchain!.map((t) => t.label)).toEqual([SPONSOR_TOPUP_LABEL, "ERC-5564 announce", "PancakeSwap V2 swapExactETHForTokens"]);
      expect(report.summary.find((c) => c.name.startsWith("Trade broadcast and mined"))!.pass).toBe(true);
      expect(report.limits.join(" ")).toMatch(/broadcast on BSC Testnet \(test funds only\)/);
      expect(report.limits).not.toContain("Trades are a signed dry run, not broadcast.");
      const funding = report.appendix_identityAndFunding.rows.find((r) => r.detail === "Funding unlinkability")!;
      expect(funding.kovo).toMatch(/links them on chain until Privacy Pools/);

      const p = prepareProofReport(report, { reportsDir: path.join(tmp, "reports"), secrets });
      expect(p.markdown).toContain("https://testnet.bscscan.com/tx/");
      expect((p.markdown + p.json).toLowerCase()).not.toContain(keyHex);
      // The leak check really covers the sponsor key: a report containing it is refused.
      const leaked = { ...report, honesty: `${report.honesty} ${keyHex}` };
      expect(() => prepareProofReport(leaked, { reportsDir: path.join(tmp, "reports"), secrets })).toThrow();
    } finally {
      await k.close();
    }
  });
});

describe("ERC-8004 identity registration on chain 97 (separate from spending runs)", () => {
  const rpcCtx = (t: KovoTransport) => ({ transport: t, mode: "direct" as const, agent: { identityAddress: identity.address }, flow: "rpc" as const });
  const direct = () => new KovoTransport({ mode: "direct", status: {} as TransportStatus, ledger: new EgressLedger() });
  const owner = identityFromPrivateKey(fromHex(`0x${"4e".repeat(32)}`));

  it("dry run: simulates register(agentURI) and sends nothing", async () => {
    const before = sent();
    const r = await registerIdentity(rpcCtx(direct()), lh(bsc.testnetUrl), { identity: owner.account, live: false });
    expect(r).toMatchObject({ chainId: 97, registry: getAddress(CONTRACTS.erc8004IdentityRegistry[97]), alreadyRegistered: false, broadcast: false, simulated: { agentId: MOCK_AGENT_ID.toString(), error: null } });
    expect(r.agentURI).toMatch(/^data:application\/json;base64,/);
    expect(JSON.parse(Buffer.from(r.agentURI!.split(",")[1]!, "base64").toString())).toMatchObject({ type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1", name: "Kovo agent" });
    expect(sent()).toBe(before);
  });

  it("live: the sponsor tops up gas, the identity signs register, the agent ID comes from the Registered event; a second call reports it", async () => {
    bsc.balances.set(SPONSOR.address.toLowerCase(), 10n * ONE_BNB);
    const minedBefore = bsc.mined.length;
    const r = await registerIdentity(rpcCtx(direct()), lh(bsc.testnetUrl), { identity: owner.account, live: true, sponsor: SPONSOR, tx: { pollMs: 1 } });
    const mined = bsc.mined.slice(minedBefore);
    expect(mined.map((m) => [m.from, m.to])).toEqual([[SPONSOR.address, owner.address], [owner.address, getAddress(CONTRACTS.erc8004IdentityRegistry[97])]]);
    expect(r).toMatchObject({ broadcast: true, alreadyRegistered: false, agentId: MOCK_AGENT_ID.toString() });
    expect(r.registration!.explorerUrl).toBe(`https://testnet.bscscan.com/tx/${mined[1]!.hash}`);
    expect(r.gasTopUp!.label).toMatch(/Testnet sponsor gas top-up/);

    const again = await registerIdentity(rpcCtx(direct()), lh(bsc.testnetUrl), { identity: owner.account, live: true, sponsor: SPONSOR, knownAgentId: r.agentId });
    expect(again).toMatchObject({ alreadyRegistered: true, agentId: r.agentId, broadcast: false });
    expect(bsc.mined.length).toBe(minedBefore + 2);
  });

  it("the CLI's register-identity runs a dry run without --live-tx, and refuses --live-tx without a key", async () => {
    const lines: string[] = [];
    const spyOut = vi.spyOn(process.stdout, "write").mockImplementation((s) => (lines.push(String(s)), true));
    const spyErr = vi.spyOn(process.stderr, "write").mockImplementation((s) => (lines.push(String(s)), true));
    try {
      for (const k of ["KOVO_LIVE_TX", "BSC_TESTNET_PRIVATE_KEY", "KOVO_CHAIN"]) vi.stubEnv(k, "");
      vi.stubEnv("KOVO_TRANSPORT", "harness");
      vi.stubEnv("KOVO_HARNESS_LATENCY_MS", "0");
      vi.stubEnv("BSC_RPC_URL", lh(bsc.mainnetUrl));
      vi.stubEnv("BSC_TESTNET_RPC_URL", lh(bsc.testnetUrl));
      vi.stubEnv("IP_ECHO_URL", lh(echo.url));
      vi.stubEnv("KOVO_DATA_DIR", path.join(tmp, "cli-data"));
      expect(await main(["register-identity"])).toBe(0);
      expect(lines.join("")).toMatch(/Simulated: would register as agent ID \d+/);
      lines.length = 0;
      expect(await main(["register-identity", "--live-tx"])).toBe(1);
      expect(lines.join("")).toMatch(/KovoConfigError: --live-tx needs a funded BSC Testnet key/);
      expect(await main(["help"])).toBe(0);
      expect(lines.join("")).toMatch(/register-identity \[--live-tx\]/);
    } finally {
      spyOut.mockRestore();
      spyErr.mockRestore();
    }
  });
});

describe("website: live transactions only on an explicit run, one per cooldown", () => {
  it("the page-load run never broadcasts; Run the demo does and links each tx; a second click inside the cooldown is a dry run", async () => {
    const { startDemoServer } = await import("../src/lib/kovo/demo-server");
    const demo = await startDemoServer();
    for (const [k, v] of Object.entries({
      KOVO_TRANSPORT: "harness", KOVO_HARNESS_LATENCY_MS: "0", KOVO_LIVE_TX: "1", BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY, KOVO_CHAIN: "",
      BSC_RPC_URL: lh(bsc.mainnetUrl), BSC_TESTNET_RPC_URL: lh(bsc.testnetUrl), IP_ECHO_URL: lh(echo.url), KOVO_DATA_DIR: path.join(tmp, "site-data"),
      KOVO_TX_POLL_MS: "1", KOVO_PUBLIC_BASE_URL: "", KOVO_LIVE_TX_COOLDOWN_SECONDS: "60",
    })) vi.stubEnv(k, v);
    (globalThis as { __kovoSite?: object }).__kovoSite = {};
    const site = await import("../src/server/site");
    bsc.balances.set(SPONSOR.address.toLowerCase(), 10n * ONE_BNB);
    try {
      const minedBefore = bsc.mined.length;
      const onLoad = await site.runDemo(demo.baseUrl);
      expect(onLoad.liveTx).toEqual({ enabled: true, usedThisRun: false, notice: null });
      expect(onLoad.kovo.trade).toMatchObject({ broadcast: false, chainId: 97, txs: [] });
      expect(bsc.mined.length).toBe(minedBefore);

      const clicked = await site.runDemo(demo.baseUrl, { fresh: true, live: true });
      expect(clicked.liveTx).toMatchObject({ enabled: true, usedThisRun: true });
      expect(clicked.kovo.trade!.broadcast).toBe(true);
      expect(clicked.kovo.trade!.note).toBe("Broadcast on BSC Testnet and mined.");
      expect(clicked.kovo.trade!.txs.map((t) => t.label)).toEqual([SPONSOR_TOPUP_LABEL, "ERC-5564 announce", "PancakeSwap V2 swapExactETHForTokens"]);
      expect(clicked.kovo.trade!.txs.every((t) => t.explorerUrl === `https://testnet.bscscan.com/tx/${t.txHash}`)).toBe(true);
      expect(clicked.direct.trade).toMatchObject({ broadcast: false });
      expect(JSON.stringify(clicked).toLowerCase()).not.toContain(keyHex);
      expect(bsc.mined.length).toBe(minedBefore + 3);

      const again = await site.runDemo(demo.baseUrl, { fresh: true, live: true });
      expect(again.liveTx!.usedThisRun).toBe(false);
      expect(again.liveTx!.notice).toMatch(/less than 60 s ago, so this run is a signed dry run/);
      expect(again.kovo.trade!.broadcast).toBe(false);
      expect(bsc.mined.length).toBe(minedBefore + 3);
    } finally {
      await demo.close();
      (globalThis as { __kovoSite?: object }).__kovoSite = {};
    }
  });
});

describe("regressions from the first live BSC Testnet run", () => {
  const swapCalls = (from: number) =>
    bsc.requests.slice(from).filter((r) => r.chain === "testnet" && r.method === "eth_call" && String((r.params[0] as { data?: string }).data ?? "").startsWith("0x7ff36ab5"));
  const quoteCalls = (from: number) =>
    bsc.requests.slice(from).filter((r) => r.chain === "testnet" && r.method === "eth_call" && String((r.params[0] as { data?: string }).data ?? "").startsWith("0xd06ca61f"));

  it("quotes on chain 97's router (not mainnet's) and caps gas in the swap eth_call, so a funded 0.002 tBNB wallet simulates without an override", async () => {
    bsc.balances.set(SPONSOR.address.toLowerCase(), 10n * ONE_BNB);
    const from = bsc.requests.length;
    const k = client({ BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY, KOVO_LIVE_TX: "1" });
    try {
      const cmp = await k.runComparison();
      expect(cmp.direct.outcomes.swap.ok).toBe(true);
      expect(cmp.kovo.outcomes.swap.ok).toBe(true);
      const quotes = quoteCalls(from);
      expect(quotes.length).toBeGreaterThanOrEqual(2);
      expect(quotes.every((r) => getAddress((r.params[0] as { to: string }).to) === getAddress(CONTRACTS.pancakeV2Router[97]))).toBe(true);
      const sims = swapCalls(from);
      expect(sims.length).toBeGreaterThanOrEqual(2);
      expect(sims.every((r) => (r.params[0] as { gas?: string }).gas === "0x493e0")).toBe(true);
      expect(cmp.kovo.outcomes.swap.data!.simulation.balanceOverrideUsed).toBe(false);
    } finally {
      await k.close();
    }
  });

  it("when the swap fails after the top-up and announce were mined, the result keeps them and the CLI prints their BscScan links", async () => {
    bsc.balances.set(SPONSOR.address.toLowerCase(), 10n * ONE_BNB);
    bsc.quoteError = "execution reverted: 0x";
    const k = client({ BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY, KOVO_LIVE_TX: "1" });
    try {
      const cmp = await k.runComparison();
      const s = cmp.kovo.outcomes.swap.data!;
      expect(cmp.kovo.outcomes.swap.ok).toBe(false);
      expect(s.failure).toMatch(/^Failed after the live setup was mined: eth_call: execution reverted: 0x/);
      expect(s.broadcast).toBe(false);
      expect(s.live!.topUp!.explorerUrl).toMatch(/^https:\/\/testnet\.bscscan\.com\/tx\/0x[0-9a-f]{64}$/);
      expect(s.live!.announce!.explorerUrl).toMatch(/^https:\/\/testnet\.bscscan\.com\/tx\/0x[0-9a-f]{64}$/);
      expect(s.live!.swap).toBeNull();
    } finally {
      await k.close();
    }

    const lines: string[] = [];
    const spyOut = vi.spyOn(process.stdout, "write").mockImplementation((x) => (lines.push(String(x)), true));
    const spyErr = vi.spyOn(process.stderr, "write").mockImplementation((x) => (lines.push(String(x)), true));
    try {
      for (const [key, v] of Object.entries({
        KOVO_TRANSPORT: "harness", KOVO_HARNESS_LATENCY_MS: "0", BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY, KOVO_LIVE_TX: "", KOVO_CHAIN: "",
        BSC_RPC_URL: lh(bsc.mainnetUrl), BSC_TESTNET_RPC_URL: lh(bsc.testnetUrl), IP_ECHO_URL: lh(echo.url), KOVO_DATA_DIR: path.join(tmp, "cli-live"), KOVO_TX_POLL_MS: "1",
      })) vi.stubEnv(key, v);
      expect(await main(["demo", "--live-tx"])).toBe(1);
    } finally {
      spyOut.mockRestore();
      spyErr.mockRestore();
      bsc.quoteError = null;
    }
    const text = lines.join("");
    expect(text).toMatch(/Testnet sponsor top-up \(temporary until Privacy Pools\): https:\/\/testnet\.bscscan\.com\/tx\/0x[0-9a-f]{64}/);
    expect(text).toMatch(/ERC-5564 announce: https:\/\/testnet\.bscscan\.com\/tx\/0x[0-9a-f]{64}/);
    expect(text).toMatch(/Swap: not broadcast\. Failed after the live setup was mined/);
    expect(text).toContain("The transactions above were mined on BSC Testnet; the swap was not.");
    expect(text).not.toContain("The With-Kovo trade was broadcast");
    expect(text.toLowerCase()).not.toContain(keyHex);
  });
});
