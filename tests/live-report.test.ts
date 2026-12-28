import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { latestLiveReport, readLiveReportFile } from "../src/server/live-report";
import * as route from "../src/app/reports/live-nym/[file]/route";

const BASE = "kovo-proof-live-nym-2026-12-28T07-27-37-731Z";
const report = (state = "live-nym") => ({
  kind: "kovo-proof-report", version: 1, generatedAt: "2026-12-28T07:27:37.731Z",
  transport: { state, label: state === "live-nym" ? "Live Nym Mixnet" : "Local Mixnet Proxy Harness" },
  chainData: { source: "live" }, run: { samples: 5 },
  summary: [{ name: "Lost-connection test", pass: true }, { name: "IP address hidden (Live Nym only)", pass: true }],
  part2_sourceIp: { exitIps: ["141.227.135.132", "2001:41d0:ab04::4:0:79"] },
  part3_bypassPrevention: { killSwitch: { summary: "3/3 refused · 0 direct fallbacks" } },
  part4_latency: { flows: [{ flow: "paid-data", direct: { p50Ms: 120 }, kovo: { p50Ms: 4800 } }, { flow: "rpc", direct: { p50Ms: 900 }, kovo: { p50Ms: 42900 } }, { flow: "swap", direct: null, kovo: { p50Ms: 22700 } }] },
});
const dirs: string[] = [];
function dirWith(files: Record<string, string>) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "kovo-live-")); dirs.push(d);
  for (const [n, c] of Object.entries(files)) fs.writeFileSync(path.join(d, n), c);
  return d;
}
afterEach(() => { vi.unstubAllEnvs(); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

describe("saved live Nym report on the website", () => {
  it("summarises the newest report pair", () => {
    const d = dirWith({ [`${BASE}.md`]: "# Kovo proof report\n", [`${BASE}.json`]: JSON.stringify(report()) });
    expect(latestLiveReport(d)).toMatchObject({
      base: BASE, transportLabel: "Live Nym Mixnet", runsPerMode: 5, lostConnection: "3/3 refused · 0 direct fallbacks",
      exitIps: ["141.227.135.132", "2001:41d0:ab04::4:0:79"], chainData: "live",
      medians: [{ flow: "paid-data", directMs: 120, kovoMs: 4800 }, { flow: "rpc", directMs: 900, kovoMs: 42900 }, { flow: "swap", directMs: null, kovoMs: 22700 }],
    });
  });

  it("shows nothing without a complete live pair, or for a non-live report", () => {
    expect(latestLiveReport(dirWith({}))).toBeNull();
    expect(latestLiveReport(dirWith({ [`${BASE}.json`]: JSON.stringify(report()) }))).toBeNull();
    expect(latestLiveReport(dirWith({ [`${BASE}.md`]: "x", [`${BASE}.json`]: JSON.stringify(report("harness")) }))).toBeNull();
    expect(latestLiveReport(path.join(os.tmpdir(), "kovo-no-such-dir"))).toBeNull();
  });

  it("serves the report files byte for byte, and nothing else", async () => {
    const md = "# Kovo proof report\n\n| a | b |\n";
    const d = dirWith({ [`${BASE}.md`]: md, [`${BASE}.json`]: JSON.stringify(report()), "secret.txt": "no" });
    vi.stubEnv("KOVO_LIVE_REPORTS_DIR", d);
    const ok = await route.GET(new Request("http://x"), { params: Promise.resolve({ file: `${BASE}.md` }) });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toMatch(/text\/markdown/);
    expect(await ok.text()).toBe(md);
    const j = await route.GET(new Request("http://x"), { params: Promise.resolve({ file: `${BASE}.json` }) });
    expect((await j.json()).kind).toBe("kovo-proof-report");
    for (const file of ["secret.txt", "../package.json", `..%2F${BASE}.md`, `${BASE}.md/../secret.txt`]) {
      expect((await route.GET(new Request("http://x"), { params: Promise.resolve({ file }) })).status).toBe(404);
    }
    expect(readLiveReportFile("../../package.json", d)).toBeNull();
  });
});
