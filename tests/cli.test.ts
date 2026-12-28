import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { startEcho, startMockBsc, type MockBsc } from "./helpers/mock-bsc";

const BIN = path.resolve("bin/kovo.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kovo-cli-"));
let bsc: MockBsc;
let echo: Awaited<ReturnType<typeof startEcho>>;
let env: Record<string, string | undefined>;

interface Result { code: number | null; stdout: string; stderr: string; timedOut: boolean }

/** Spawning the CLI (Node plus tsx) is slow on Windows: allow it, and never leave a child behind. */
const CHILD_TIMEOUT_MS = 30_000;
const TEST_TIMEOUT_MS = 120_000;
const children = new Set<ChildProcess>();

function kovo(args: string[], extra: Record<string, string | undefined> = {}, opts: { untilStdout?: RegExp; then?: (out: string) => Promise<void> } = {}): Promise<Result> {
  return new Promise((resolve) => {
    // The IPC channel lets the test ask a server command to stop cleanly ("stop"), which works on
    // Windows too; child.kill() there ends the process without running its shutdown code.
    const child = spawn(process.execPath, [BIN, ...args], { cwd: tmp, env: { ...env, ...extra } as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    children.add(child);
    let stdout = "";
    let stderr = "";
    let triggered = false;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, CHILD_TIMEOUT_MS);
    child.stdout!.on("data", async (d) => {
      stdout += d;
      if (opts.untilStdout && !triggered && opts.untilStdout.test(stdout)) {
        triggered = true;
        try {
          await opts.then?.(stdout);
        } finally {
          if (child.connected) child.send("stop");
          else child.kill();
        }
      }
    });
    child.stderr!.on("data", (d) => (stderr += d));
    child.on("close", (code) => {
      clearTimeout(timer);
      children.delete(child);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

/** Stops any child still running and waits until it has exited, so its files are released. */
async function stopChildren() {
  await Promise.all([...children].map((c) => new Promise<void>((resolve) => {
    if (c.exitCode !== null || c.signalCode !== null) return resolve();
    c.once("exit", () => resolve());
    c.kill();
  })));
}

beforeAll(async () => {
  bsc = await startMockBsc();
  echo = await startEcho();
  const lh = (u: string) => u.replace("127.0.0.1", "localhost");
  const base: Record<string, string | undefined> = { ...process.env };
  for (const k of Object.keys(base)) if (k.startsWith("KOVO_") || k.startsWith("NYM_") || k.startsWith("BSC_") || k === "NODE_USE_ENV_PROXY") delete base[k];
  env = {
    ...base,
    KOVO_DATA_DIR: path.join(tmp, "data"),
    KOVO_TRANSPORT: "harness",
    KOVO_HARNESS_LATENCY_MS: "0",
    BSC_RPC_URL: lh(bsc.mainnetUrl),
    BSC_TESTNET_RPC_URL: lh(bsc.testnetUrl),
    IP_ECHO_URL: lh(echo.url),
  };
});
afterAll(async () => {
  await stopChildren();
  await bsc.close();
  await echo.close();
  // Windows can hold a file briefly after a process exits: retry the removal.
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}, TEST_TIMEOUT_MS);

const NYM_DOWN = { KOVO_TRANSPORT: "nym", NYM_SOCKS5_URL: "socks5h://127.0.0.1:1" };

describe("kovo CLI", { timeout: TEST_TIMEOUT_MS }, () => {
  it("status: labels the harness, and reports Nym unreachable with exit code 1", async () => {
    const h = await kovo(["status"]);
    expect(h.code).toBe(0);
    expect(h.stdout).toContain("Transport:  Local Mixnet Proxy Harness");
    const d = await kovo(["status"], NYM_DOWN);
    expect(d.code).toBe(1);
    expect(d.stdout).toContain("SOCKS5 unreachable: requests stopped");
    const bad = await kovo(["status"], { ...NYM_DOWN, NYM_SOCKS5_URL: "socks5://127.0.0.1:1080" });
    expect(bad.code).toBe(1);
    expect(bad.stderr).toMatch(/KovoConfigError: Refusing socks5:\/\//);
  });

  it("stealth: prints a fresh spending address and hides the key unless --unsafe-print-key", async () => {
    const a = await kovo(["stealth"]);
    const b = await kovo(["stealth"]);
    const addr = (r: Result) => /Address:\s+(0x[0-9a-fA-F]{40})/.exec(r.stdout)![1]!;
    expect(a.code).toBe(0);
    expect(addr(a)).not.toBe(addr(b));
    expect(a.stdout).toContain("Private key:          hidden");
    expect(a.stdout).not.toMatch(/Private key:\s+0x/);
    expect(a.stdout).toMatch(/Public identity:\s+(0x[0-9a-fA-F]{40}) \(not used to pay or sign\)/);
    const l1 = await kovo(["stealth", "--label", "s1"]);
    const l2 = await kovo(["stealth", "--label", "s1"]);
    expect(addr(l1)).toBe(addr(l2));
    const u = await kovo(["stealth", "--unsafe-print-key"]);
    const key = /Private key:\s+(0x[0-9a-f]{64})/.exec(u.stdout)![1]! as `0x${string}`;
    expect(privateKeyToAccount(key).address).toBe(addr(u));
    expect(u.stderr).toMatch(/WARNING: a private key was printed/);
  });

  it("run: completes all three tasks both ways and shows 3/3 refused · 0 direct fallbacks", async () => {
    const r = await kovo(["run"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/paid-data\s+done\s+done/);
    expect(r.stdout).toMatch(/swap\s+done\s+done/);
    expect(r.stdout).toContain("* Wallet used to pay");
    expect(r.stdout).toContain("Lost-connection test: 3/3 refused · 0 direct fallbacks");
    expect(r.stdout).toContain("does not hide your IP address");
  });

  it("run: with Nym down, Kovo tasks are stopped (fail closed) and the lost-connection test still passes", async () => {
    const r = await kovo(["run"], NYM_DOWN);
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(/rpc\s+done\s+stopped \(fail closed\)/);
    expect(r.stdout).toContain("Lost-connection test: 3/3 refused · 0 direct fallbacks");
  });

  it("proof --out: writes Markdown and JSON, labelled harness and mock", async () => {
    const out = path.join(tmp, "out", "harness");
    const r = await kovo(["proof", "--out", out, "--samples", "1"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("MOCK CHAIN DATA");
    const files = fs.readdirSync(out);
    expect(files.filter((f) => f.endsWith(".md"))).toHaveLength(1);
    expect(files.filter((f) => f.endsWith(".json"))).toHaveLength(1);
    const report = JSON.parse(fs.readFileSync(path.join(out, files.find((f) => f.endsWith(".json"))!), "utf8"));
    expect(report.transport.state).toBe("harness");
    expect(report.chainData.mockData).toBe(true);
    const down = await kovo(["proof"], NYM_DOWN);
    expect(down.code).toBe(1);
    expect(down.stderr).toContain("No report written");
  });

  it("identity: runs the separate identity check", async () => {
    const r = await kovo(["identity"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Identity check through: Local Mixnet Proxy Harness");
    expect(r.stdout).toMatch(/bsc-testnet: chain 97/);
  });

  it("proxy: starts on 127.0.0.1, serves /status, and stops cleanly", async () => {
    let body: { status?: { label?: string } } = {};
    const r = await kovo(["proxy", "--port", "0"], {}, {
      untilStdout: /listening on (http:\/\/127\.0\.0\.1:\d+)[\s\S]*Ctrl\+C/,
      then: async (out) => {
        const url = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(out)![1];
        body = (await (await fetch(`${url}/status`)).json()) as typeof body;
      },
    });
    expect(r.timedOut).toBe(false);
    expect(body.status?.label).toBe("Local Mixnet Proxy Harness");
    expect(r.stdout).toContain("Stopped.");
    expect(r.code).toBe(0);
  });

  it("serve-demo: serves only the demo seller and trade simulator", async () => {
    const seen: Record<string, number> = {};
    const r = await kovo(["serve-demo", "--port", "0", "--trust-proxy"], {}, {
      untilStdout: /Demo seller:\s+(http:\/\/127\.0\.0\.1:\d+)[\s\S]*Ctrl\+C/,
      then: async (out) => {
        const base = /Demo seller:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(out)![1];
        seen.alpha = (await fetch(`${base}/api/v1/alpha`)).status;
        seen.bep322 = (await fetch(`${base}/api/v1/bep322`, { method: "POST", body: "{}" })).status;
        seen.observations = (await fetch(`${base}/api/v1/observations`)).status;
        seen.root = (await fetch(`${base}/`)).status;
        // A tunnel connects from this machine and adds X-Forwarded-For: the seller must use it
        // as the caller IP and not report it as an identifying header the agent sent.
        const viaTunnel = await (await fetch(`${base}/api/v1/alpha`, { headers: { "x-forwarded-for": "198.51.100.73" } })).json() as { forwardedHeaders: string };
        seen.trusted = viaTunnel.forwardedHeaders === "trusted" ? 1 : 0;
      },
    });
    expect(r.timedOut).toBe(false);
    expect(seen).toEqual({ alpha: 402, bep322: 200, observations: 404, root: 404, trusted: 1 });
    expect(r.stdout).toContain("Forwarding headers: trusted (configured to run behind a tunnel)");
    expect(r.stdout).toContain("never broadcasts");
    expect(r.code).toBe(0);
  });

  it("unknown commands and bad flags exit 64 with help", async () => {
    expect((await kovo(["frobnicate"])).code).toBe(64);
    expect((await kovo(["proof", "--out"])).code).toBe(64);
    const h = await kovo(["help"]);
    expect(h.code).toBe(0);
    expect(h.stdout).toContain("Usage: kovo <command>");
  });
});
