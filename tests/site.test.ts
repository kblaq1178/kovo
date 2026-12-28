import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startDemoServer, type DemoServer } from "../src/lib/kovo/demo-server";
import { startEcho, startMockBsc, type MockBsc } from "./helpers/mock-bsc";
import { originFor, SiteError } from "../src/server/site";
import * as alpha from "../src/app/api/v1/alpha/route";
import * as demo from "../src/app/api/demo/route";
import * as identity from "../src/app/api/identity/route";
import * as lost from "../src/app/api/lost-connection/route";
import * as report from "../src/app/api/report/route";
import * as status from "../src/app/api/status/route";

let bsc: MockBsc;
let echo: Awaited<ReturnType<typeof startEcho>>;
let services: DemoServer;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "kovo-site-"));
const req = (p: string, init?: RequestInit) => new Request(`http://localhost:3000${p}`, init);
const post = (p: string, body: unknown = {}) => req(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  bsc = await startMockBsc();
  echo = await startEcho();
  services = await startDemoServer();
});
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("KOVO_TRANSPORT", "harness");
  vi.stubEnv("KOVO_HARNESS_LATENCY_MS", "0");
  vi.stubEnv("BSC_RPC_URL", bsc.mainnetUrl);
  vi.stubEnv("BSC_TESTNET_RPC_URL", bsc.testnetUrl);
  vi.stubEnv("IP_ECHO_URL", echo.url);
  vi.stubEnv("KOVO_DATA_DIR", dataDir);
  // No Next server in tests: point Flows 1 and 3 at a local seller and simulator.
  vi.stubEnv("KOVO_ALPHA_URL", `${services.baseUrl}/api/v1/alpha`);
  vi.stubEnv("KOVO_BEP322_URL", `${services.baseUrl}/api/v1/bep322`);
  vi.stubEnv("KOVO_PUBLIC_BASE_URL", "");
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await bsc.close();
  await echo.close();
  await services.close();
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const identityKeyHex = () => JSON.parse(fs.readFileSync(path.join(dataDir, "kovo-identity.json"), "utf8")).privateKey.slice(2).toLowerCase();

describe("origin guard", () => {
  it("accepts loopback and the configured address, refuses other hosts", () => {
    expect(originFor(new Request("http://localhost:3000/api/demo"))).toBe("http://localhost:3000");
    expect(originFor(new Request("http://127.0.0.1:3100/x"))).toBe("http://127.0.0.1:3100");
    expect(() => originFor(new Request("https://evil.example/api/demo"))).toThrow(SiteError);
    vi.stubEnv("KOVO_PUBLIC_BASE_URL", "https://kovo.example/");
    expect(originFor(new Request("https://evil.example/api/demo"))).toBe("https://kovo.example");
  });

  it("never trusts forwarded host headers; the configured public base URL wins", () => {
    const forged = new Request("http://localhost:3000/api/demo", { headers: { "x-forwarded-host": "evil.example", "x-forwarded-proto": "https", host: "evil.example" } });
    expect(originFor(forged)).toBe("http://localhost:3000");
    vi.stubEnv("KOVO_PUBLIC_BASE_URL", "https://kovo-demo.example");
    expect(originFor(forged)).toBe("https://kovo-demo.example");
  });

  it("the demo API refuses a foreign origin with HTTP 400", async () => {
    const r = await demo.POST(new Request("https://evil.example/api/demo", { method: "POST", body: "{}" }));
    expect(r.status).toBe(400);
  });
});

describe("website API routes", () => {
  it("GET /api/status reports the explicit harness", async () => {
    expect(await (await status.GET(req("/api/status"))).json()).toMatchObject({ state: "harness", label: "Local Mixnet Proxy Harness", claimsNymExit: false });
  });

  it("GET /api/v1/alpha answers with an HTTP 402 challenge", async () => {
    const r = await alpha.GET(req("/api/v1/alpha"));
    expect(r.status).toBe(402);
    expect(r.headers.get("x-payment-required")).toBeTruthy();
  });

  it("POST /api/demo runs the three tasks both ways and labels mock chain data", async () => {
    const r = await demo.POST(post("/api/demo", { mode: "both" }));
    const s = await r.json();
    expect(r.status).toBe(200);
    expect(s.direct.ok).toEqual({ paidData: true, rpc: true, swap: true });
    expect(s.kovo.ok).toEqual({ paidData: true, rpc: true, swap: true });
    expect(s.kovo.wallet).not.toBe(s.identity);
    expect(s.kovo.seller).toMatchObject({ payer: s.kovo.wallet, reason: null, description: null, resourceUrl: null, headers: [] });
    expect(s.direct.seller.reason).toBe("pre-trade-signal");
    expect(s.mockChainData).toBe(true);
    expect(JSON.stringify(s).toLowerCase()).not.toContain(identityKeyHex());
  });

  it("POST /api/demo with a single mode", async () => {
    const r = await (await demo.POST(post("/api/demo", { mode: "kovo" }))).json();
    expect(r).toMatchObject({ mode: "kovo", run: { ok: { paidData: true, rpc: true, swap: true } } });
    expect((await demo.POST(post("/api/demo", { mode: "sideways" }))).status).toBe(400);
  });

  it("GET /api/identity never includes a key", async () => {
    const body = JSON.stringify(await (await identity.GET()).json()).toLowerCase();
    expect(body).toContain("registeredonchain");
    expect(body).not.toContain(identityKeyHex());
    expect(body).not.toContain("privatekey");
  });

  it("POST /api/lost-connection: 3/3 refused, 0 direct fallbacks", async () => {
    expect(await (await lost.POST(post("/api/lost-connection"))).json()).toMatchObject({ summary: "3/3 refused · 0 direct fallbacks", passed: true });
  });

  it("POST /api/report starts a background job; the page collects it; GET downloads it", async () => {
    const start = await report.POST(post("/api/report", { samples: 1 }));
    expect(start.status).toBe(202);
    let job = await start.json();
    expect(job).toMatchObject({ status: "running", samples: 1, result: null });
    // A second start while running returns the same job instead of a second run.
    expect((await (await report.POST(post("/api/report", { samples: 1 }))).json()).id).toBe(job.id);
    expect((await report.GET(req(`/api/report?job=${job.id}&format=md`))).status).toBe(409);
    for (let i = 0; i < 300 && job.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 100));
      job = await (await report.GET(req(`/api/report?job=${job.id}`))).json();
    }
    expect(job.status).toBe("done");
    expect(job.result.markdown.match(/^## Part \d/gm)).toEqual(["## Part 1", "## Part 2", "## Part 3", "## Part 4"]);
    expect(job.result.report.chainData.mockData).toBe(true);
    expect(job.result.markdown.toLowerCase()).not.toContain(identityKeyHex());
    const g = await report.GET(req(`/api/report?job=${job.id}&format=json`));
    expect(g.headers.get("content-disposition")).toMatch(/attachment; filename="kovo-proof-harness-.*\.json"/);
    expect(JSON.parse(await g.text()).kind).toBe("kovo-proof-report");
    expect((await report.GET(req("/api/report?job=nope"))).status).toBe(404);
  });

  it("with Nym unreachable: the demo shows Kovo stopped, and no report is written", async () => {
    vi.stubEnv("KOVO_TRANSPORT", "nym");
    vi.stubEnv("NYM_SOCKS5_URL", "socks5h://127.0.0.1:1");
    const s = await (await demo.POST(post("/api/demo"))).json();
    expect(s.transport).toMatchObject({ state: "unreachable", usable: false });
    expect(s.kovo.refused).toBe(true);
    expect(s.direct.ok.paidData).toBe(true);
    const r = await report.POST(post("/api/report", { samples: 1 }));
    expect(r.status).toBe(503); // refused up front, no job started
    expect((await r.json()).error).toMatch(/stopped every request/);
  });
});
