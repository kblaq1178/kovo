/**
 * The salt in the on-chain resource commitment, keccak256(resource || nonce || salt), is the seller's
 * on-chain offer MAC. The privacy claim rests on it never becoming public. A real seller is
 * instrumented to record every salt it issues; a full live settlement then runs through every output
 * path, and each output is searched for those salts. Against the local mock chain (real contract
 * bytecode in an in-process EVM); nothing reaches a real network.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { deploySettlement } from "../src/lib/kovo/onchain";
import { startDemoServer, type DemoServer } from "../src/lib/kovo/demo-server";
import { ALPHA_PATH, AlphaSeller } from "../src/lib/kovo/seller";
import { EgressLedger, KovoTransport, type TransportStatus } from "../src/lib/kovo/transport";
import { prepareProofReport } from "../src/lib/kovo/proof-render";
import { encodeHeaderJson, type PaymentChallenge } from "../src/lib/kovo/x402";
import { createKovoClient } from "../src/sdk/index";
import { startLocalProxy } from "../src/proxy/server";
import { main } from "../src/cli/index";
import { startEcho, startMockBsc, type MockBsc } from "./helpers/mock-bsc";

/** Test-only key: never holds anything on a real network. */
const SPONSOR_KEY = `0x${"5b".repeat(32)}` as const;
const SPONSOR = privateKeyToAccount(SPONSOR_KEY);
const lh = (u: string) => u.replace("127.0.0.1", "localhost");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kovo-salt-"));
let bsc: MockBsc;
let echo: Awaited<ReturnType<typeof startEcho>>;
let demo: DemoServer;
let seller: AlphaSeller;
let settlement: `0x${string}`;
/** Every salt (on-chain offer MAC) the seller issued, lower-case hex without 0x. */
const salts: string[] = [];

const leaks = (text: string) => salts.filter((s) => text.toLowerCase().includes(s));
const filesUnder = (dir: string): string[] =>
  fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? filesUnder(path.join(dir, d.name)) : [path.join(dir, d.name)])) : [];

/** Captures everything written to stdout, stderr and the console while `fn` runs. */
async function captured<T>(fn: () => Promise<T>): Promise<{ value: T; text: string }> {
  const out: string[] = [];
  const spies = [
    vi.spyOn(process.stdout, "write").mockImplementation((x) => (out.push(String(x)), true)),
    vi.spyOn(process.stderr, "write").mockImplementation((x) => (out.push(String(x)), true)),
    ...(["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void out.push(a.map(String).join(" ")))),
  ];
  try {
    return { value: await fn(), text: out.join("") };
  } finally {
    for (const s of spies) s.mockRestore();
  }
}

function env(extra: Record<string, string> = {}) {
  const base: Record<string, string> = {
    KOVO_TRANSPORT: "harness", KOVO_HARNESS_LATENCY_MS: "0", KOVO_CHAIN: "", KOVO_LIVE_TX: "", KOVO_TX_POLL_MS: "1",
    BSC_TESTNET_PRIVATE_KEY: SPONSOR_KEY, KOVO_X402_SETTLEMENT_ADDRESS: settlement, KOVO_X402_RECIPIENT: "",
    BSC_RPC_URL: lh(bsc.mainnetUrl), BSC_TESTNET_RPC_URL: lh(bsc.testnetUrl), IP_ECHO_URL: lh(echo.url), IP_ECHO_V6_URL: "",
    KOVO_ALPHA_URL: `${lh(demo.baseUrl)}${ALPHA_PATH}`, KOVO_BEP322_URL: `${lh(demo.baseUrl)}/api/v1/bep322`, KOVO_PUBLIC_BASE_URL: "",
    KOVO_DATA_DIR: path.join(tmp, "data"), KOVO_LIVE_TX_COOLDOWN_SECONDS: "0", KOVO_CHALLENGE_MAC_KEY: "",
  };
  for (const [k, v] of Object.entries({ ...base, ...extra })) vi.stubEnv(k, v);
}

beforeAll(async () => {
  bsc = await startMockBsc();
  echo = await startEcho();
  bsc.balances.set(SPONSOR.address.toLowerCase(), 100n * 10n ** 18n);
  const t = new KovoTransport({ mode: "direct", status: {} as TransportStatus, ledger: new EgressLedger() });
  settlement = (await deploySettlement({ transport: t, mode: "direct", agent: { identityAddress: SPONSOR.address }, flow: "rpc" }, lh(bsc.testnetUrl), SPONSOR, { live: true, tx: { pollMs: 1 } })).contractAddress!;
  seller = new AlphaSeller({ onchain: { settlementContract: settlement, rpcUrl: lh(bsc.testnetUrl), receiptAttempts: 1 } });
  const issue = seller.issueChallenge.bind(seller);
  seller.issueChallenge = (resource?: string) => {
    const c = issue(resource);
    if (c.onchain) salts.push(c.onchain.mac.slice(2).toLowerCase());
    return c;
  };
  demo = await startDemoServer({ seller });
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await demo.close();
  await bsc.close();
  await echo.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("the commitment salt never becomes public", () => {
  it("CLI demo --live-tx (text and --json): the payment settles, and no salt reaches stdout, stderr or the console", async () => {
    env();
    const before = salts.length;
    const text = await captured(() => main(["demo", "--live-tx"]));
    expect(text.value).toBe(0);
    expect(text.text).toMatch(/x402 payment \(KovoX402Settlement\.pay\): https:\/\/testnet\.bscscan\.com\/tx\/0x[0-9a-f]{64} \(verified by the seller\)/);
    const json = await captured(() => main(["demo", "--live-tx", "--json"]));
    expect(json.value).toBe(0);
    expect(JSON.parse(json.text).comparison.kovo.outcomes["paid-data"].data.receipt.settlement).toBe("onchain-bsc-testnet");
    expect(salts.length).toBeGreaterThan(before);
    expect(leaks(text.text)).toEqual([]);
    expect(leaks(json.text)).toEqual([]);
  }, 60_000);

  it("proof --live-tx: no salt in any file it writes, in its output, or in any committed file under reports/", async () => {
    env();
    const out = path.join(tmp, "reports", "harness");
    const run = await captured(() => main(["proof", "--live-tx", "--samples", "1", "--out", out]));
    expect(run.value).toBe(0);
    const files = filesUnder(out);
    expect(files.some((f) => f.endsWith(".md")) && files.some((f) => f.endsWith(".json"))).toBe(true);
    expect(fs.readFileSync(files.find((f) => f.endsWith(".json"))!, "utf8")).toContain("settled on BSC Testnet and mined (KovoX402Settlement)");
    for (const f of [...files, ...filesUnder(path.resolve("reports"))]) expect({ file: f, leaks: leaks(fs.readFileSync(f, "latin1")) }).toEqual({ file: f, leaks: [] });
    expect(leaks(run.text)).toEqual([]);
  }, 60_000);

  it("the report writer refuses a report that contains a salt", async () => {
    env({ KOVO_LIVE_TX: "1" });
    const k = createKovoClient({});
    try {
      const secrets: Uint8Array[] = [];
      const report = await k.runProofHarness({ samples: 1, collectSecrets: secrets });
      const used = salts.at(-1)!;
      expect(secrets.some((b) => Buffer.from(b).toString("hex") === used)).toBe(true);
      expect(() => prepareProofReport(report, { reportsDir: path.join(tmp, "r2"), secrets })).not.toThrow();
      expect(() => prepareProofReport({ ...report, honesty: `${report.honesty} 0x${used}` }, { reportsDir: path.join(tmp, "r2"), secrets })).toThrow();
    } finally {
      await k.close();
    }
  }, 60_000);

  it("SDK and local proxy results, the seller's observations and its rejection messages carry no salt", async () => {
    env({ KOVO_LIVE_TX: "1" });
    const k = createKovoClient({});
    try {
      const cmp = await k.runComparison();
      expect(cmp.kovo.outcomes["paid-data"].data!.receipt!.settlement).toBe("onchain-bsc-testnet");
      expect(leaks(JSON.stringify(cmp, (_k, v) => (typeof v === "bigint" ? v.toString() : v)))).toEqual([]);
      expect(leaks(JSON.stringify(await k.fetchPaidAlpha()))).toEqual([]);
    } finally {
      await k.close();
    }
    env();
    const proxy = await startLocalProxy({ port: 0 });
    try {
      const body = await (await fetch(`${proxy.url}/alpha`)).text();
      expect(body).toContain("receipt");
      expect(leaks(body)).toEqual([]);
    } finally {
      await proxy.close();
    }
    const observations = await (await fetch(`${lh(demo.baseUrl)}/api/v1/observations`)).text();
    expect(observations).toContain("authorizationFields");
    expect(leaks(observations)).toEqual([]);
    expect(leaks(JSON.stringify(seller.observations))).toEqual([]);
    // A rejected authorization that carries the salt does not get it echoed back.
    const r402 = await seller.handle({ method: "GET", path: ALPHA_PATH, headers: {} });
    const c = JSON.parse(r402.body).challenge as PaymentChallenge;
    const bad = await seller.handle({ method: "GET", path: ALPHA_PATH, headers: { "x-payment": encodeHeaderJson({ scheme: "eip712", payer: SPONSOR.address, signature: "0x00", nonce: c.nonce, expiry: c.expiry, mac: c.onchain!.mac, txHash: `0x${"ab".repeat(32)}` }) } });
    expect(bad.status).toBe(402);
    expect(leaks(bad.body + JSON.stringify(bad.headers))).toEqual([]);
  }, 60_000);

  it("the website's demo snapshot carries no salt", async () => {
    env({ KOVO_LIVE_TX: "1", KOVO_ALPHA_URL: "", KOVO_BEP322_URL: "" });
    (globalThis as { __kovoSite?: object }).__kovoSite = {};
    const site = await import("../src/server/site");
    const own = site.seller();
    const issue = own.issueChallenge.bind(own);
    own.issueChallenge = (resource?: string) => {
      const c = issue(resource);
      if (c.onchain) salts.push(c.onchain.mac.slice(2).toLowerCase());
      return c;
    };
    const server = await startDemoServer({ seller: own });
    try {
      const snap = await site.runDemo(lh(server.baseUrl), { fresh: true, live: true });
      expect(snap.kovo.payment?.settled).toBe(true);
      expect(leaks(JSON.stringify(snap))).toEqual([]);
    } finally {
      await server.close();
      (globalThis as { __kovoSite?: object }).__kovoSite = {};
    }
  }, 60_000);

  it("on chain: no salt in any pay() calldata or PaymentSettled log", async () => {
    const pays = bsc.mined.filter((m) => m.to?.toLowerCase() === settlement.toLowerCase());
    expect(pays.length).toBeGreaterThanOrEqual(3);
    for (const m of pays) {
      expect(leaks(m.data)).toEqual([]);
      const r = await (await fetch(lh(bsc.testnetUrl), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [m.hash] }) })).text();
      expect(leaks(r)).toEqual([]);
    }
  });
});

describe("the seller's MAC key, from which every salt is derived, stays private", () => {
  it("a serialized seller contains neither its key nor any issued salt", async () => {
    const key = "k".repeat(40);
    const s = new AlphaSeller({ macKey: key, onchain: { settlementContract: settlement, rpcUrl: lh(bsc.testnetUrl) } });
    const c = JSON.parse((await s.handle({ method: "GET", path: ALPHA_PATH, headers: {} })).body).challenge as PaymentChallenge;
    const text = JSON.stringify(s, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    expect(text).not.toContain(key);
    expect(text).not.toMatch(/"macKey"|"issued"/);
    expect(text.toLowerCase()).not.toContain(c.onchain!.mac.slice(2).toLowerCase());
    expect(Object.keys(s)).not.toEqual(expect.arrayContaining(["macKey"]));
    expect(Object.keys(s)).not.toEqual(expect.arrayContaining(["issued"]));
  });

  it("the config never serializes KOVO_CHALLENGE_MAC_KEY but still gives it to the seller, and refuses a short key", async () => {
    const { loadConfig } = await import("../src/lib/kovo/config");
    const key = "a-random-secret-of-at-least-32-characters";
    const c = loadConfig({ KOVO_CHALLENGE_MAC_KEY: key });
    expect(c.challengeMacKey).toBe(key);
    expect(JSON.stringify(c, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).not.toContain(key);
    expect(JSON.stringify({ ...c }, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).not.toContain(key);
    // Two sellers built from the same config key agree on the MACs (so the key really reaches them).
    const a = new AlphaSeller({ macKey: c.challengeMacKey });
    const challenge = JSON.parse((await a.handle({ method: "GET", path: ALPHA_PATH, headers: {} })).body).challenge as PaymentChallenge;
    const b = new AlphaSeller({ macKey: loadConfig({ KOVO_CHALLENGE_MAC_KEY: key }).challengeMacKey });
    const r = await b.handle({ method: "GET", path: ALPHA_PATH, headers: { "x-payment": encodeHeaderJson({ scheme: "eip712", payer: SPONSOR.address, signature: "0x00", nonce: challenge.nonce, expiry: challenge.expiry, mac: challenge.mac }) } });
    expect(JSON.parse(r.body).error).toBe("bad-signature"); // MAC accepted; only the dummy signature fails
    expect(() => loadConfig({ KOVO_CHALLENGE_MAC_KEY: "short" })).toThrow(/too short: use a random secret of at least 32 characters/);
  });
});
