import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { decodeFunctionData, getAddress, parseTransaction, keccak256, type Hex, type TransactionSerialized } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { identityFromPrivateKey } from "../src/lib/kovo/crypto/identity";
import { fromHex } from "../src/lib/kovo/crypto/keys";
import { startDemoServer, type DemoServer } from "../src/lib/kovo/demo-server";
import { Bep322Simulator } from "../src/lib/kovo/bep322";
import { killSwitchFlows, runComparison, runIdentityCheck, runThreeFlows, type FlowUrls } from "../src/lib/kovo/flows";
import { PANCAKE_V2_ROUTER_ABI } from "../src/lib/kovo/rpc";
import { createSession } from "../src/lib/kovo/session";
import { prepareCompliantFunding, verifyMerkleProof } from "../src/privacy/privacy-pools";
import {
  KovoFailClosedError,
  KovoTransport,
  LocalMixnetHarness,
  resolveTransport,
  runFailClosedKillSwitch,
  type TransportStatus,
} from "../src/lib/kovo/transport/index";
import { QUOTE_OUT, startEcho, startMockBsc, type MockBsc } from "./helpers/mock-bsc";

const identity = identityFromPrivateKey(fromHex(`0x${"5a".repeat(32)}`));
let demo: DemoServer;
let bsc: MockBsc;
let echo: Awaited<ReturnType<typeof startEcho>>;
let harness: LocalMixnetHarness;
let urls: FlowUrls;
const viaLocalhost = (u: string) => u.replace("127.0.0.1", "localhost");

beforeAll(async () => {
  demo = await startDemoServer();
  bsc = await startMockBsc();
  echo = await startEcho();
  harness = new LocalMixnetHarness({ latencyMs: [0, 0] });
  await harness.start();
  // Hostnames (not IPs), so the harness log can show DNS was resolved at the proxy.
  urls = {
    alphaUrl: viaLocalhost(`${demo.baseUrl}/api/v1/alpha`),
    bep322Url: viaLocalhost(`${demo.baseUrl}/api/v1/bep322`),
    rpcUrl: viaLocalhost(bsc.mainnetUrl),
    testnetRpcUrl: viaLocalhost(bsc.testnetUrl),
    ipEchoUrl: viaLocalhost(echo.url),
  };
});
afterAll(async () => {
  await harness.stop();
  await demo.close();
  await bsc.close();
  await echo.close();
});
beforeEach(() => {
  bsc.swapMode = "needs-override";
});

async function harnessTransport() {
  const r = await resolveTransport({ selection: "harness", socks5Url: "", requireLiveNym: false, ipEchoUrl: urls.ipEchoUrl, harness });
  return new KovoTransport({ mode: "kovo", status: r.status, ledger: r.ledger });
}
const directTransport = () => new KovoTransport({ mode: "direct", status: {} as TransportStatus });

describe("Direct vs Kovo, all three flows", () => {
  it("Without Kovo: the identity pays and signs, and the seller sees the metadata and headers", async () => {
    const { direct } = await runComparison({ identity, direct: directTransport(), kovo: await harnessTransport(), urls });
    const paid = direct.outcomes["paid-data"];
    const rpc = direct.outcomes.rpc;
    const swap = direct.outcomes.swap;
    expect([paid.ok, rpc.ok, swap.ok]).toEqual([true, true, true]);
    expect(direct.walletUsed).toBe(identity.address);
    expect(paid.data!.receipt!.payer).toBe(identity.address);
    expect(swap.data!.signedTx.recoveredSigner).toBe(identity.address);
    const seen = paid.data!.sellerObserved!;
    expect(seen.resourceUrl).toBe(urls.alphaUrl);
    expect(seen.description).toBe("CAKE/WBNB 15m alpha snapshot for session strategy");
    expect(seen.reason).toBe("pre-trade-signal");
    expect(seen.identifyingHeaders["x-agent-id"]).toBe(identity.address);
    expect(seen.identifyingHeaders["user-agent"]).toBeTruthy();
    expect(seen.embeddedChallenge).toBe(true);
    expect(paid.route).toBe("clearnet");
  });

  it("With Kovo: a fresh ERC-5564 wallet pays and signs, and the seller sees no metadata or identifying headers", async () => {
    const kovoT = await harnessTransport();
    const { kovo, changes } = await runComparison({ identity, direct: directTransport(), kovo: kovoT, urls });
    const paid = kovo.outcomes["paid-data"];
    const swap = kovo.outcomes.swap;
    expect([paid.ok, kovo.outcomes.rpc.ok, swap.ok]).toEqual([true, true, true]);
    expect(kovo.walletUsed).not.toBe(identity.address);
    expect(kovo.session.announcement?.stealthAddress).toBe(kovo.walletUsed);
    expect(kovo.session.verification).toEqual({ recoveredKeyMatches: true, viewTagMatches: true });
    expect(paid.data!.receipt!.payer).toBe(kovo.walletUsed);
    expect(paid.data!.receiptPayerIsWallet).toBe(true);
    expect(swap.data!.signedTx.recoveredSigner).toBe(kovo.walletUsed);
    expect(swap.data!.submission.result!.signer).toBe(kovo.walletUsed);

    const seen = paid.data!.sellerObserved!;
    expect(seen.resourceUrl).toBeNull();
    expect(seen.description).toBeNull();
    expect(seen.reason).toBeNull();
    expect(seen.identifyingHeaders).toEqual({});
    expect(seen.embeddedChallenge).toBe(false);
    expect(seen.authorizationFields).toEqual(["scheme", "payer", "signature", "nonce", "expiry", "mac"]);

    // Every flow went through the harness, by hostname, with no leaks.
    for (const f of ["paid-data", "rpc", "swap"] as const) {
      expect(kovo.outcomes[f].route).toBe("harness");
      expect(kovo.outcomes[f].egressIp).toBe("127.0.0.1");
    }
    expect(kovo.transport.label).toBe("Local Mixnet Proxy Harness");
    expect(kovo.transport.claimsNymExit).toBe(false);
    expect(kovo.leaks).toEqual({ directEgressAttemptsInKovoMode: 0, localDnsQueriesInKovoMode: 0 });
    expect(harness.connects.length).toBeGreaterThan(0);
    expect(harness.connects.every((c) => c.addressType === "domain" && c.host === "localhost")).toBe(true);
    expect(kovoT.ledger.records.every((r) => r.route === "harness")).toBe(true);

    // The comparison marks only real differences. The harness does not hide the IP, so that row is unchanged.
    const row = (d: string) => changes.find((c) => c.detail === d)!;
    expect(row("Wallet used to pay").changed).toBe(true);
    expect(row("description the seller received")).toMatchObject({ withKovo: "not sent", changed: true });
    expect(row("IP address the seller saw").changed).toBe(false);
    expect(row("Egress IP (rpc)").changed).toBe(false);
  });

  it("Kovo strips identifying headers from RPC calls too; Direct sends them", async () => {
    bsc.requests.length = 0;
    await runThreeFlows({ transport: await harnessTransport(), session: createSession({ mode: "kovo", identity }), urls });
    expect(bsc.requests.length).toBeGreaterThan(0);
    for (const r of bsc.requests) {
      expect(r.headers["user-agent"]).toBeUndefined();
      expect(r.headers["x-agent-id"]).toBeUndefined();
      expect(r.headers["accept-language"]).toBeUndefined();
    }
    bsc.requests.length = 0;
    await runThreeFlows({ transport: directTransport(), session: createSession({ mode: "direct", identity }), urls });
    expect(bsc.requests.every((r) => r.headers["x-agent-id"] === identity.address)).toBe(true);
  });

  it("the Kovo RPC flow reads chain state and the spending wallet on mainnet and testnet, plus a PancakeSwap quote", async () => {
    const session = createSession({ mode: "kovo", identity });
    const run = await runThreeFlows({ transport: await harnessTransport(), session, urls });
    const d = run.outcomes.rpc.data!;
    expect(d.mainnet).toMatchObject({ chainId: 56, chainIdMatches: true, blockNumber: 0x2e1a3b0, registeredOnChain: false });
    expect(d.testnet).toMatchObject({ chainId: 97, chainIdMatches: true });
    expect(d.mainnet.account).toMatchObject({ role: "spending", address: session.spendingAddress });
    expect(d.testnet.account).toMatchObject({ role: "spending", address: session.spendingAddress });
    expect(d.mainnet.erc8004Registry).toMatchObject({ address: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432", hasCode: true });
    expect(d.testnet.erc8004Registry.address).toBe("0x8004A818BFB912233c491871b3d84c89A494BD9e");
    expect(d.quote.amountOut).toBe(QUOTE_OUT.toString());
    const methods = new Set(bsc.requests.map((r) => r.method));
    for (const m of ["eth_blockNumber", "eth_chainId", "eth_getBalance", "eth_getTransactionCount", "eth_gasPrice", "eth_getCode", "eth_call"]) expect(methods).toContain(m);
  });
});

describe("identity reads are separate from spending runs", () => {
  const mentionsIdentity = (v: unknown) => {
    const text = JSON.stringify(v).toLowerCase();
    return text.includes(identity.address.slice(2).toLowerCase());
  };

  it("a normal Kovo-mode run never sends the identity address to the RPC provider (or the seller or simulator)", async () => {
    bsc.requests.length = 0;
    const sellerBefore = demo.seller.observations.length;
    const simBefore = demo.simulator.observations.length;
    const run = await runThreeFlows({ transport: await harnessTransport(), session: createSession({ mode: "kovo", identity }), urls });
    expect([run.outcomes["paid-data"].ok, run.outcomes.rpc.ok, run.outcomes.swap.ok]).toEqual([true, true, true]);
    expect(bsc.requests.length).toBeGreaterThan(10);
    for (const r of bsc.requests) {
      expect(mentionsIdentity(r.params)).toBe(false);
      expect(mentionsIdentity(r.headers)).toBe(false);
    }
    expect(mentionsIdentity(demo.seller.observations.slice(sellerBefore))).toBe(false);
    expect(mentionsIdentity(demo.simulator.observations.slice(simBefore))).toBe(false);
    expect(run.outcomes.swap.data!.submission.observed!.identifyingHeaders).toEqual({});
  });

  it("Direct mode still reads the identity wallet (it is the wallet that spends)", async () => {
    bsc.requests.length = 0;
    const run = await runThreeFlows({ transport: directTransport(), session: createSession({ mode: "direct", identity }), urls });
    expect(run.outcomes.rpc.data!.mainnet.account).toMatchObject({ role: "identity", address: identity.address });
    expect(bsc.requests.some((r) => r.method === "eth_getBalance" && mentionsIdentity(r.params))).toBe(true);
  });

  it("the identity check runs only when requested, through the selected transport", async () => {
    bsc.requests.length = 0;
    const t = await harnessTransport();
    const before = harness.connects.length;
    const r = await runIdentityCheck({ transport: t, identity, urls });
    expect(r).toMatchObject({ ok: true, identityAddress: identity.address, route: "harness", transportLabel: "Local Mixnet Proxy Harness" });
    expect(r.mainnet.account).toMatchObject({ role: "identity", address: identity.address, nonce: 0 });
    expect(r.testnet.chainId).toBe(97);
    expect(harness.connects.length).toBeGreaterThan(before);
    expect(t.ledger.records.every((x) => x.route === "harness")).toBe(true);
    for (const m of ["eth_getBalance", "eth_getTransactionCount"]) {
      expect(bsc.requests.some((x) => x.method === m && mentionsIdentity(x.params))).toBe(true);
    }
    // Kovo mode scrubs headers on the identity check too.
    expect(bsc.requests.every((x) => x.headers["x-agent-id"] === undefined)).toBe(true);
  });

  it("the identity check fails closed when Nym is unreachable, and sends nothing", async () => {
    const res = await resolveTransport({ selection: "nym", socks5Url: "socks5h://127.0.0.1:1", requireLiveNym: false, ipEchoUrl: urls.ipEchoUrl });
    const t = new KovoTransport({ mode: "kovo", status: res.status, ledger: res.ledger });
    const before = bsc.requests.length;
    const err = await runIdentityCheck({ transport: t, identity, urls }).catch((e) => e);
    expect(err).toBeInstanceOf(KovoFailClosedError);
    expect(bsc.requests.length).toBe(before);
    expect(t.ledger.directEgressAttemptsInKovoMode).toBe(0);
  });
});

describe("Flow 3: PancakeSwap V2 trade dry run", () => {
  it("encodes real swapExactETHForTokens calldata, simulates with a recorded balance override, signs, and is not broadcast", async () => {
    const session = createSession({ mode: "kovo", identity });
    const before = Math.floor(Date.now() / 1000);
    const run = await runThreeFlows({ transport: await harnessTransport(), session, urls });
    const s = run.outcomes.swap.data!;
    expect(s.ok).toBe(true);
    expect(s.simulation).toMatchObject({ ok: true, balanceOverrideUsed: true, gasSource: "eth_estimateGas" });
    expect(s.broadcast).toBe(false);
    expect(s.submission.result).toMatchObject({ dryRun: true, broadcast: false, simulator: "kovo-bep322-dry-run" });

    // Nothing was ever sent to the chain node as a transaction.
    expect(bsc.requests.some((r) => r.method === "eth_sendRawTransaction" || r.method === "eth_sendPrivateTransaction")).toBe(false);

    // Decode what was actually signed and submitted.
    const obs = demo.simulator.observations.at(-1)!;
    expect(obs.signer).toBe(session.spendingAddress);
    expect(s.submission.result!.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(s.router).toBe("0x10ED43C718714eb63d5aA57B78B54704E256024E");
    expect(s.amountInWei).toBe("1000000000000000");
    expect(s.amountOutMin).toBe(((QUOTE_OUT * 9900n) / 10000n).toString());
    expect(s.deadline).toBeGreaterThanOrEqual(before + 600);
    expect(s.deadline).toBeLessThanOrEqual(before + 602);
    expect(s.calldataSelector).toBe("0x7ff36ab5"); // swapExactETHForTokens
    expect(s.path).toEqual(["0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c", "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82"]);
  });

  it("the signed transaction decodes to the expected PancakeSwap call", async () => {
    const session = createSession({ mode: "kovo", identity });
    const run = await runThreeFlows({ transport: await harnessTransport(), session, urls });
    const s = run.outcomes.swap.data!;
    const tx = parseTransaction(s.signedTx.raw! as TransactionSerialized);
    expect(tx).toMatchObject({ type: "legacy", chainId: 56, nonce: 0, value: 10n ** 15n });
    expect(getAddress(tx.to!)).toBe("0x10ED43C718714eb63d5aA57B78B54704E256024E");
    expect(tx.gas).toBe((0x2dc6cn * 12n) / 10n);
    const { functionName, args } = decodeFunctionData({ abi: PANCAKE_V2_ROUTER_ABI, data: tx.data! });
    expect(functionName).toBe("swapExactETHForTokens");
    const [amountOutMin, path, to, deadline] = args as [bigint, string[], string, bigint];
    expect(amountOutMin).toBe((QUOTE_OUT * 9900n) / 10000n);
    expect(path.map((p) => getAddress(p))).toEqual(s.path);
    expect(getAddress(to)).toBe(session.spendingAddress);
    expect(Number(deadline)).toBe(s.deadline);
    expect(s.signedTx.hash).toBe(keccak256(s.signedTx.raw!));
    expect(JSON.stringify(run)).not.toContain(session.spendingPrivateKey ? Buffer.from(session.spendingPrivateKey).toString("hex") : "never");
  });

  it("a failed simulation is reported as a failure and nothing is signed or submitted", async () => {
    bsc.swapMode = "revert";
    const submissionsBefore = demo.simulator.observations.length;
    const run = await runThreeFlows({ transport: await harnessTransport(), session: createSession({ mode: "kovo", identity }), urls });
    const s = run.outcomes.swap;
    expect(s.ok).toBe(false);
    expect(s.data!.simulation.ok).toBe(false);
    expect(s.data!.failure).toMatch(/Simulation failed: .*INSUFFICIENT_OUTPUT_AMOUNT/);
    expect(s.data!.submission.attempted).toBe(false);
    expect(demo.simulator.observations.length).toBe(submissionsBefore);
  });
});

describe("demo services and forwarding headers", () => {
  const rpc = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendPrivateTransaction", params: [] });
  it("not configured: the tunnel's X-Forwarded-For counts as a caller header", async () => {
    await fetch(`${demo.baseUrl}/api/v1/alpha`, { headers: { "x-forwarded-for": "198.51.100.73" } });
    expect(demo.seller.observations.at(-1)).toMatchObject({ callerIp: "127.0.0.1", forwardedHeaders: "not-trusted", identifyingHeaders: { "x-forwarded-for": "198.51.100.73" } });
  });

  it("configured to run behind a tunnel: the forwarded caller IP is recorded and the header is not counted", async () => {
    const tunnelled = await startDemoServer({ trustProxy: true });
    try {
      await fetch(`${tunnelled.baseUrl}/api/v1/alpha`, { headers: { "x-forwarded-for": "198.51.100.73" } });
      expect(tunnelled.seller.observations.at(-1)).toMatchObject({ callerIp: "198.51.100.73", forwardedHeaders: "trusted", identifyingHeaders: {} });
      await fetch(`${tunnelled.baseUrl}/api/v1/bep322`, { method: "POST", headers: { "x-forwarded-for": "198.51.100.73" }, body: rpc });
      expect(tunnelled.simulator.observations.at(-1)).toMatchObject({ callerIp: "198.51.100.73", forwardedHeaders: "trusted", identifyingHeaders: {} });
    } finally {
      await tunnelled.close();
    }
  });
});

describe("BEP-322 dry-run simulator", () => {
  const account = privateKeyToAccount(`0x${"78".repeat(32)}`);
  const call = async (sim: Bep322Simulator, method: string, params: unknown[]) =>
    JSON.parse((await sim.handle({ method: "POST", path: "/api/v1/bep322", headers: {}, body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }) })).body);

  it("accepts the private submission methods, recovers the signer, and never broadcasts", async () => {
    const sim = new Bep322Simulator();
    const raw = await account.signTransaction({ type: "legacy", chainId: 56, nonce: 3, gasPrice: 1n, gas: 21000n, to: account.address, value: 5n });
    for (const [m, p] of [
      ["eth_sendPrivateTransaction", [{ tx: raw }]],
      ["eth_sendPrivateTransaction", [raw]],
      ["eth_sendPrivateRawTransaction", [raw]],
    ] as const) {
      const r = await call(sim, m, [...p]);
      expect(r.result).toMatchObject({ dryRun: true, broadcast: false, signer: account.address, nonce: 3, chainId: 56, note: "Signed dry run, not broadcast." });
    }
    const bundle = await call(sim, "eth_sendBundle", [{ txs: [raw, raw] }]);
    expect(bundle.result.bundle).toHaveLength(2);
  });

  it("refuses public broadcast methods and garbage", async () => {
    const sim = new Bep322Simulator();
    expect((await call(sim, "eth_sendRawTransaction", ["0x00"])).error.code).toBe(-32601);
    expect((await call(sim, "eth_sendPrivateTransaction", [{ tx: "0xdeadbeef" }])).error.code).toBe(-32602);
    expect((await call(sim, "eth_sendPrivateTransaction", [])).error.code).toBe(-32602);
  });
});

describe("lost-connection test with the three full flows", () => {
  it("3/3 refused, 0 direct fallbacks, and nothing reaches the seller, the RPC node, or the simulator", async () => {
    const sellerBefore = demo.seller.observations.length;
    const simBefore = demo.simulator.observations.length;
    const rpcBefore = bsc.requests.length;
    const echoBefore = echo.hits();
    const r = await runFailClosedKillSwitch(killSwitchFlows(urls));
    expect(r.summary).toBe("3/3 refused · 0 direct fallbacks");
    expect(r.passed).toBe(true);
    expect(r.results.map((x) => [x.flow, x.refused, x.errorName, x.directFallback])).toEqual([
      ["paid-data", true, "KovoFailClosedError", false],
      ["rpc", true, "KovoFailClosedError", false],
      ["swap", true, "KovoFailClosedError", false],
    ]);
    expect(demo.seller.observations.length).toBe(sellerBefore);
    expect(demo.simulator.observations.length).toBe(simBefore);
    expect(bsc.requests.length).toBe(rpcBefore);
    expect(echo.hits()).toBe(echoBefore);
  });

  it("with Nym unreachable, the normal three-flow run is refused too (no harness, no direct)", async () => {
    const r = await resolveTransport({ selection: "nym", socks5Url: "socks5h://127.0.0.1:1", requireLiveNym: false, ipEchoUrl: urls.ipEchoUrl });
    const t = new KovoTransport({ mode: "kovo", status: r.status, ledger: r.ledger });
    const before = bsc.requests.length;
    const run = await runThreeFlows({ transport: t, session: createSession({ mode: "kovo", identity }), urls });
    for (const f of ["paid-data", "rpc", "swap"] as const) {
      expect(run.outcomes[f]).toMatchObject({ ok: false, refused: true, errorName: "KovoFailClosedError", egressIp: null });
    }
    expect(bsc.requests.length).toBe(before);
    expect(run.leaks.directEgressAttemptsInKovoMode).toBe(0);
  });
});

describe("live Nym destinations", () => {
  it("refuses loopback seller and simulator URLs under live Nym, before sending anything", async () => {
    const daemon = new LocalMixnetHarness({ latencyMs: [0, 0] });
    await daemon.start();
    try {
      const r = await resolveTransport({
        selection: "nym", socks5Url: daemon.url, requireLiveNym: true, ipEchoUrl: urls.ipEchoUrl,
        ipProbe: { direct: async () => "198.51.100.7", viaProxy: async () => "203.0.113.9" },
      });
      const t = new KovoTransport({ mode: "kovo", status: r.status, ledger: r.ledger });
      const sellerBefore = demo.seller.observations.length;
      const run = await runThreeFlows({ transport: t, session: createSession({ mode: "kovo", identity }), urls });
      expect(run.outcomes["paid-data"]).toMatchObject({ ok: false, errorName: "KovoConfigError" });
      expect(run.outcomes["paid-data"].error).toMatch(/KOVO_PUBLIC_BASE_URL/);
      expect(run.outcomes.swap.errorName).toBe("KovoConfigError");
      expect(demo.seller.observations.length).toBe(sellerBefore);
    } finally {
      await daemon.stop();
    }
  });
});

describe("optional simulated Privacy Pools funding", () => {
  it("is labelled simulated, has no deposit hash, carries no secrets, and its proof verifies", () => {
    const wallet = createSession({ mode: "kovo", identity }).spendingAddress;
    const r = prepareCompliantFunding({ spendingAddress: wallet });
    expect(r).toMatchObject({ simulated: true, label: "Simulated", depositTxHash: null, spendingAddress: wallet });
    expect(r.inclusionProof.verified).toBe(true);
    expect(r.inclusionProof.leaf).toBe(r.commitment);
    expect(Object.keys(r)).not.toContain("secret");
    expect(Object.keys(r)).not.toContain("nullifier");
    const tampered = { ...r.inclusionProof, siblings: [`0x${"11".repeat(32)}` as Hex, ...r.inclusionProof.siblings.slice(1)] };
    expect(verifyMerkleProof(tampered)).toBe(false);
  });
});
