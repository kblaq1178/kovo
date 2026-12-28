/**
 * kovo <command>   (or: npm run kovo -- <command>)
 *
 *   status                 direct IP vs SOCKS5 exit IP; Live Nym Mixnet or not
 *   stealth [--label L]    a fresh ERC-5564 spending address (key hidden unless --unsafe-print-key)
 *   run [--privacy-pools]  Direct vs Kovo, three flows, what changed, lost-connection test
 *   proof [--out DIR] [--samples N] [--privacy-pools]
 *                          the four-part report as Markdown and JSON
 *   proxy [--port 8787] [--label L]
 *                          the local proxy on 127.0.0.1
 *   identity               the identity wallet check (separate from spending runs)
 *
 * Add --json to status, stealth, run, or identity for machine-readable output.
 */
import { loadConfig, loadTestnetSponsor } from "../lib/kovo/config";
import { loadDotEnv } from "../lib/kovo/dotenv";
import { loadOrCreateIdentity } from "../lib/kovo/crypto/identity";
import { isLoopbackAddress } from "../lib/kovo/scrub";
import { createSession, publicSession, revealSpendingKey } from "../lib/kovo/session";
import path from "node:path";
import { formatEther } from "viem";
import { ipPrefix, jsonPathsOf, prepareProofReport, redactIps, savePreparedReport, type PreparedReport } from "../lib/kovo/proof-render";
import { resolveTransportFromConfig, KovoFailClosedError } from "../lib/kovo/transport/index";
import { createKovoClient } from "../sdk/index";
import { DEFAULT_PROXY_PORT, startLocalProxy } from "../proxy/server";

interface Args {
  command: string;
  flags: Set<string>;
  values: Map<string, string>;
}

const VALUE_FLAGS = new Set(["--out", "--samples", "--port", "--label"]);

export function parseArgs(argv: string[]): Args {
  const flags = new Set<string>();
  const values = new Map<string, string>();
  let command = "";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (VALUE_FLAGS.has(a)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      values.set(a, v);
      i++;
    } else if (a.startsWith("--")) flags.add(a);
    else if (!command) command = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }
  return { command, flags, values };
}

const HELP = `Kovo: privacy proxy for AI agents on BNB Chain

Usage: kovo <command> [options]   (or: npm run kovo -- <command> [options])

  status                  Compare your direct IP with the SOCKS5 exit IP
  stealth [--label L]     Print a fresh ERC-5564 spending address
          [--unsafe-print-key]  also print its private key (trusted machine only)
  run [--privacy-pools] [--live-tx]
                          Run the three tasks without and with Kovo, and the lost-connection test
                          (--live-tx: broadcast the With-Kovo trade on BSC Testnet; needs
                          BSC_TESTNET_PRIVATE_KEY. Without it, the trade is a signed dry run)
  demo [...]              Same as run
  proof [--out DIR] [--samples N] [--privacy-pools] [--redact-direct-ip] [--live-tx]
                          Write the four-part proof report (Markdown and JSON)
  serve-demo [--port 8790] [--trust-proxy]
                          Serve only the demo seller and trade simulator on 127.0.0.1
                          (for a temporary tunnel during a live Nym run; --trust-proxy
                          trusts the tunnel's X-Forwarded-For)
  proxy [--port ${DEFAULT_PROXY_PORT}] [--label L]
                          Start the local proxy on 127.0.0.1
  identity                Check the public identity wallet (separate from spending runs)
  register-identity [--live-tx]
                          Register the ERC-8004 identity on BSC Testnet, or show the existing
                          registration (separate from spending runs; dry run without --live-tx)
  deploy-x402 [--live-tx] Deploy the KovoX402Settlement contract on BSC Testnet from the testnet
                          sponsor (a gas estimate without --live-tx)

Options: --json (status, stealth, run, identity, register-identity, deploy-x402)
Settings come from the environment, or a .env file in the current folder (see .env.example).`;

const out = (s = "") => process.stdout.write(s + "\n");
const err = (s = "") => process.stderr.write(s + "\n");
const json = (v: unknown) => out(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2));

async function status(a: Args): Promise<number> {
  const config = loadConfig();
  const r = await resolveTransportFromConfig(config);
  try {
    if (a.flags.has("--json")) json(r.status);
    else {
      out(`Transport:  ${r.status.label}`);
      out(`SOCKS5:     ${r.status.socks5Url}`);
      if (r.status.state !== "harness") {
        out(`Direct IP:  ${r.status.directIp ?? "unmeasured"}`);
        out(`Exit IP:    ${r.status.exitIp ?? "unmeasured"}`);
      }
      out(r.status.detail);
      out(`Trades:     ${config.chain === "bsc-testnet" ? "BSC Testnet (chain 97)" : "BSC Mainnet (chain 56), dry run only"}; live transactions ${config.liveTx ? "on" : "off (signed dry run)"}`);
      // The sponsor's address only, so it can be funded from a faucet. Never the key.
      const sponsor = config.testnetSponsorConfigured ? loadTestnetSponsor() : null;
      if (sponsor) out(`Testnet sponsor: ${sponsor.account.address} (fund it from a BSC Testnet faucet)`);
    }
    return r.status.usable ? 0 : 1;
  } finally {
    await r.harness?.stop();
  }
}

function stealth(a: Args): number {
  const config = loadConfig();
  const identity = loadOrCreateIdentity(config.dataDir);
  const s = createSession({ mode: "kovo", identity, sessionLabel: a.values.get("--label") });
  const unsafe = a.flags.has("--unsafe-print-key");
  if (a.flags.has("--json")) {
    json({ ...publicSession(s), ...(unsafe ? { spendingPrivateKey: revealSpendingKey(s, { unsafe: true }) } : {}) });
  } else {
    out("Fresh ERC-5564 spending wallet");
    out(`  Address:              ${s.spendingAddress}`);
    out(`  Public identity:      ${identity.address} (not used to pay or sign)`);
    out(`  Meta-address:         ${s.metaAddress}`);
    out(`  Ephemeral public key: ${s.announcement!.ephemeralPublicKey}`);
    out(`  View tag:             ${s.announcement!.viewTag}`);
    out(`  Key recovery checked: ${s.verification!.recoveredKeyMatches && s.verification!.viewTagMatches ? "yes" : "NO"}`);
    if (!unsafe) out("  Private key:          hidden (add --unsafe-print-key on a trusted machine to show it)");
    else out(`  Private key:          ${revealSpendingKey(s, { unsafe: true })}`);
  }
  if (unsafe) err("WARNING: a private key was printed. Do not share it, screenshot it, or paste it anywhere.");
  if (identity.warning) err(identity.warning);
  return 0;
}

/** --live-tx turns live transactions on; without it, KOVO_LIVE_TX decides. */
const liveOption = (a: Args) => (a.flags.has("--live-tx") ? { liveTx: true } : {});

async function run(a: Args): Promise<number> {
  const client = createKovoClient({ mode: "kovo", fundingMode: a.flags.has("--privacy-pools") ? "privacy-pools-simulated" : "none", ...liveOption(a) });
  try {
    const st = await client.status();
    if (!a.flags.has("--json")) out(`Transport: ${st.label}\n`);
    const cmp = await client.runComparison();
    const ks = await client.runFailClosedKillSwitch();
    const funding = a.flags.has("--privacy-pools") ? client.prepareCompliantFunding() : null;
    const flows = ["paid-data", "rpc", "swap"] as const;
    if (a.flags.has("--json")) {
      json({ transport: st, comparison: cmp, lostConnectionTest: ks, funding });
    } else {
      out("Tasks          Without Kovo   With Kovo");
      for (const f of flows) {
        const d = cmp.direct.outcomes[f];
        const k = cmp.kovo.outcomes[f];
        out(`${f.padEnd(15)}${(d.ok ? "done" : "failed").padEnd(15)}${k.ok ? "done" : k.refused ? "stopped (fail closed)" : `failed: ${k.error ?? (k.data as { failure?: string | null } | null)?.failure ?? "unknown"}`}`);
      }
      out("\nWhat changed");
      for (const c of cmp.changes) {
        out(`  ${c.changed ? "*" : " "} ${c.detail}`);
        out(`      without: ${c.withoutKovo}`);
        out(`      with:    ${c.withKovo}`);
      }
      out("  (* = different with Kovo)");
      if (st.state === "harness") out("\nNote: the Local Mixnet Proxy Harness does not hide your IP address; the IP rows are expected to match.");
      out(`\nLost-connection test: ${ks.summary}${ks.passed ? "" : "  FAILED"}`);
      if (funding) out(`\nPrivacy Pools funding (Simulated): commitment ${funding.commitment}, proof ${funding.inclusionProof.verified ? "verifies" : "fails"}, no deposit made.`);
      const live = cmp.kovo.outcomes.swap.data?.live;
      const paid = cmp.kovo.outcomes["paid-data"].data;
      const settled = !!paid?.settlement && paid.receiptVerified;
      if (live) {
        out("\nBSC Testnet transactions (With Kovo):");
        if (live.topUp) out(`  ${live.topUp.label}: ${live.topUp.explorerUrl}`);
        else if (live.topUpSkipped) out(`  ${live.sponsorLabel}: skipped, ${live.topUpSkipped}`);
        if (live.announce) out(`  ${live.announce.label}: ${live.announce.explorerUrl}`);
        if (paid?.settlement) out(`  ${paid.settlement.label}: ${paid.settlement.explorerUrl}${paid.receiptVerified ? " (verified by the seller)" : ` (not accepted: ${paid.failure ?? "unknown"})`}`);
        else if (paid?.failure?.startsWith("on-chain payment failed") || paid?.failure?.startsWith("refused to pay on chain")) out(`  x402 payment: not settled. ${paid.failure}`);
        if (live.swap) out(`  ${live.swap.label}: ${live.swap.explorerUrl} (block ${live.swap.blockNumber}, gas ${live.swap.gasUsed})`);
        else out(`  Swap: not broadcast. ${cmp.kovo.outcomes.swap.data?.failure ?? cmp.kovo.outcomes.swap.error ?? "it did not complete"}`);
        out("  The sponsor's top-up is public and links it to the spending wallet until Privacy Pools.");
        const pay = settled ? "The With-Kovo payment was settled on BSC Testnet; the Without-Kovo payment is signed but not settled." : "Payments are signed but not settled.";
        out(live.swap
          ? `\n${pay} The With-Kovo trade was broadcast on BSC Testnet; the Without-Kovo trade is a signed dry run.`
          : `\n${pay} The transactions above were mined on BSC Testnet; the swap was not.`);
      } else {
        out("\nPayments are signed but not settled. Trades are a signed dry run, not broadcast.");
      }
    }
    const allOk = flows.every((f) => cmp.kovo.outcomes[f].ok && cmp.direct.outcomes[f].ok);
    return allOk && ks.passed ? 0 : 1;
  } finally {
    await client.close();
  }
}

async function proof(a: Args): Promise<number> {
  const samples = Number(a.values.get("--samples") ?? 3);
  if (!Number.isInteger(samples) || samples < 1 || samples > 50) throw new Error("--samples must be an integer from 1 to 50");
  const client = createKovoClient({ mode: "kovo", fundingMode: a.flags.has("--privacy-pools") ? "privacy-pools-simulated" : "none", ...liveOption(a) });
  try {
    out("Checking the transport...");
    const st = await client.status();
    out(`Transport: ${st.label}`);
    if (!st.usable) {
      err(st.detail);
      err("No report written: Kovo stopped every request, so there is nothing to prove.");
      return 1;
    }
    const urls = await client.urls();
    if (st.state === "live-nym") {
      const loop = [urls.alphaUrl, urls.bep322Url].filter((u) => {
        const h = new URL(u).hostname;
        return h === "localhost" || isLoopbackAddress(h);
      });
      if (loop.length) {
        err("Live Nym needs a public seller and simulator: set KOVO_PUBLIC_BASE_URL (or KOVO_ALPHA_URL and KOVO_BEP322_URL).");
        return 1;
      }
    }
    // Preflight: every destination, directly and through Kovo, before the long run.
    out("Preflight: checking every destination directly and through Kovo...");
    const pf = await client.preflight();
    for (const c of pf.checks) out(`  ${c.ok ? "ok  " : c.required ? "FAIL" : "n/a "}  ${c.route === "kovo" ? "through Kovo" : "direct      "}  ${c.name}: ${c.detail}`);
    if (pf.directDnsRetries) out(`  Direct DNS retries during preflight: ${pf.directDnsRetries} (recorded; never in Kovo mode)`);
    if (!pf.ok) {
      const kovoTestnet = pf.checks.find((c) => c.route === "kovo" && c.name === "BSC testnet RPC" && !c.ok);
      err("Preflight failed, so the long run was not started and nothing was written.");
      if (kovoTestnet) err("The testnet RPC is not reachable through Kovo (the exit may not allow its port). Rerun with a port-443 testnet endpoint: BSC_TESTNET_RPC_URL, or -TestnetRpcUrl in live-nym-run.ps1.");
      return 1;
    }

    const secrets: Uint8Array[] = [];
    const report = await client.runProofHarness({ samples, onProgress: (m) => out(m), collectSecrets: secrets });
    const p2 = report.part2_sourceIp;
    // Mask every one of the operator's own addresses (IPv4 and IPv6, every sample), never an exit.
    const redact = a.flags.has("--redact-direct-ip")
      ? p2.directIps.filter((ip) => !p2.exitIps.includes(ip) && !isLoopbackAddress(ip))
      : [];
    const show = (text: string) => redactIps(text, redact);

    let prepared: PreparedReport;
    try {
      prepared = prepareProofReport(report, { outDir: a.values.get("--out"), secrets, redactIps: redact });
    } catch (e) {
      err(`Not accepted: ${(e as Error).message}. Nothing was written.`);
      return 2;
    }

    // The check summary always prints, with the operator's own addresses masked.
    out("");
    for (const c of report.summary) out(show(`${c.pass === null ? "n/a " : c.pass ? "pass" : "FAIL"}  ${c.name}`));
    out("");
    if (report.chainData.mockData) out("MOCK CHAIN DATA: this report is labelled as mock and is not a live result.");
    out(show(report.honesty));
    if (redact.length) {
      const v6 = redact.filter((ip) => ip.includes(":")).length;
      out(`Masked the operator's own addresses everywhere in both files (${redact.length - v6} IPv4, ${v6} IPv6).`);
    }
    const exits = new Set(p2.exitIps);
    out(`IP addresses left in the report: ${prepared.ipsLeft.length ? prepared.ipsLeft.map((ip) => (exits.has(ip) ? `${ip} (measured exit)` : isLoopbackAddress(ip) ? `${ip} (loopback)` : `${ipPrefix(ip)} (NOT VERIFIED)`)).join(", ") : "none"}`);

    const failed = report.summary.filter((c) => c.pass === false);
    if (prepared.unexpectedIps.length || failed.length) {
      for (const ip of prepared.unexpectedIps) {
        err(`Not verified: an address in ${ipPrefix(ip)} appears at ${jsonPathsOf(prepared.json, ip).join(", ")}; it was not measured as an exit through Kovo.`);
      }
      for (const c of failed) err(show(`Failed check: ${c.name}: ${c.detail}`));
      const kept = savePreparedReport(prepared, path.resolve("reports", "tmp", "rejected"));
      err(`Not accepted: nothing was written to ${prepared.dir}.`);
      err(`A rejected copy, for inspection only, is in ${path.dirname(kept.markdownPath)} (ignored by git). Do not commit it.`);
      return 2;
    }
    const written = savePreparedReport(prepared);
    out(`Markdown: ${written.markdownPath}`);
    out(`JSON:     ${written.jsonPath}`);
    return 0;
  } finally {
    await client.close();
  }
}

async function proxy(a: Args): Promise<number> {
  const port = Number(a.values.get("--port") ?? DEFAULT_PROXY_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("--port must be 0-65535 (0 = any free port)");
  const p = await startLocalProxy({ port, sessionLabel: a.values.get("--label") });
  const st = await p.client.status();
  out(`Kovo local proxy listening on ${p.url}`);
  out(`Transport: ${st.label}`);
  if (!st.usable) out(`Every request will be stopped (HTTP 503) until this is fixed: ${st.detail}`);
  out("Endpoints: GET /status, GET /alpha, POST /rpc, POST /swap, POST /forward. Ctrl+C to stop.");
  await waitForStop();
  await p.close();
  out("Stopped.");
  return 0;
}

/**
 * Waits for Ctrl+C (SIGINT) or SIGTERM. When a Node parent started this process with an IPC
 * channel (tests, scripts), a "stop" message or the parent going away also stops it cleanly:
 * on Windows, killing a child process cannot run a signal handler.
 */
function waitForStop(): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = () => {
      process.off("SIGINT", done);
      process.off("SIGTERM", done);
      if (process.send) {
        process.off("message", onMessage);
        process.off("disconnect", done);
        if (process.connected) process.disconnect();
      }
      resolve();
    };
    const onMessage = (m: unknown) => { if (m === "stop") done(); };
    process.once("SIGINT", done);
    process.once("SIGTERM", done);
    if (process.send) {
      process.on("message", onMessage);
      process.once("disconnect", done);
    }
  });
}

async function serveDemo(a: Args): Promise<number> {
  const port = Number(a.values.get("--port") ?? 8790);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("--port must be 0-65535");
  const { startDemoServer } = await import("../lib/kovo/demo-server");
  const config = loadConfig();
  const { AlphaSeller, sellerOnchain } = await import("../lib/kovo/seller");
  const trustProxy = a.flags.has("--trust-proxy") || config.trustProxy;
  const d = await startDemoServer({ host: "127.0.0.1", port, observations: false, trustProxy, seller: new AlphaSeller({ macKey: config.challengeMacKey, trustProxy, ...sellerOnchain(config) }) });
  out(`Demo seller:     ${d.baseUrl}/api/v1/alpha`);
  out(`Trade simulator: ${d.baseUrl}/api/v1/bep322  (dry run, never broadcasts)`);
  out(trustProxy
    ? "Forwarding headers: trusted (configured to run behind a tunnel). The caller IP comes from X-Forwarded-For."
    : "Forwarding headers: not trusted. Add --trust-proxy when this runs behind a tunnel.");
  out(config.x402SettlementAddress
    ? `x402 settlement: on-chain on BSC Testnet through ${config.x402SettlementAddress} (signed-only payments are still accepted)`
    : "x402 settlement: payments are signed but not settled (set KOVO_X402_SETTLEMENT_ADDRESS for on-chain settlement)");
  out("Nothing else is served. Point a temporary tunnel at this address only. Ctrl+C to stop.");
  await waitForStop();
  await d.close();
  out("Stopped.");
  return 0;
}

async function identity(a: Args): Promise<number> {
  const client = createKovoClient({ mode: "kovo" });
  try {
    const r = await client.identityCheck();
    if (a.flags.has("--json")) json(r);
    else {
      out(`Identity check through: ${r.transportLabel}`);
      out(`Identity: ${r.identityAddress}`);
      for (const c of [r.mainnet, r.testnet]) {
        out(`  ${c.chain}: chain ${c.chainId}, block ${c.blockNumber}, balance ${c.account.balanceBnb} BNB, nonce ${c.account.nonce}, ERC-8004 registry code: ${c.erc8004Registry.hasCode ? "yes" : "no"}`);
      }
      out(r.testnet.registrationNote);
    }
    return r.ok ? 0 : 1;
  } finally {
    await client.close();
  }
}

async function deployX402Cmd(a: Args): Promise<number> {
  const client = createKovoClient({ mode: "kovo", ...liveOption(a) });
  try {
    const st = await client.status();
    if (!st.usable) {
      err(st.detail);
      err("Not deployed: Kovo stopped every request.");
      return 1;
    }
    const r = await client.deployX402({ live: a.flags.has("--live-tx") ? true : undefined });
    if (a.flags.has("--json")) json(r);
    else {
      out(`Through: ${st.label}`);
      out(`Deployer (testnet sponsor): ${r.deployer}`);
      out(`Gas estimate: ${r.gasEstimate} at ${r.gasPriceWei} wei per gas (about ${formatEther(BigInt(r.estimatedCostWei))} tBNB)`);
      if (r.broadcast) {
        out(`KovoX402Settlement deployed on BSC Testnet: ${r.contractAddress}`);
        out(`  Contract: ${r.addressUrl}`);
        out(`  Deployment: ${r.explorerUrl} (block ${r.blockNumber}, gas ${r.gasUsed})`);
        out("  The code at that address matches the compiled contract.");
        out("\nAdd this line to .env, so the seller offers on-chain settlement and live runs pay through it:");
        out(`KOVO_X402_SETTLEMENT_ADDRESS=${r.contractAddress}`);
      } else out(r.note);
    }
    return 0;
  } finally {
    await client.close();
  }
}

async function registerIdentityCmd(a: Args): Promise<number> {
  const client = createKovoClient({ mode: "kovo", ...liveOption(a) });
  try {
    const st = await client.status();
    if (!st.usable) {
      err(st.detail);
      err("Not registered: Kovo stopped every request.");
      return 1;
    }
    const r = await client.registerIdentity({ live: a.flags.has("--live-tx") ? true : undefined });
    if (a.flags.has("--json")) json(r);
    else {
      out(`Through: ${st.label}`);
      out(`ERC-8004 identity registry (BSC Testnet): ${r.registry}`);
      out(`Identity: ${r.identityAddress}`);
      if (r.alreadyRegistered) out(`Already registered${r.agentId ? `: agent ID ${r.agentId}` : ""}. ${r.note}`);
      else if (r.broadcast) {
        if (r.gasTopUp) out(`  ${r.gasTopUp.label}: ${r.gasTopUp.explorerUrl}`);
        out(`  Registered: agent ID ${r.agentId}`);
        out(`  ${r.registration!.label}: ${r.registration!.explorerUrl}`);
        out("  The sponsor's gas top-up is public and links the sponsor to the identity.");
      } else {
        out(r.simulated?.error ? `Simulated registration would fail: ${r.simulated.error}` : `Simulated: would register as agent ID ${r.simulated?.agentId}, gas ${r.simulated?.gasEstimate}.`);
        out(r.note);
      }
    }
    return r.alreadyRegistered || r.broadcast || (!r.simulated?.error && r.simulated !== null) ? 0 : 1;
  } finally {
    await client.close();
  }
}

export async function main(argv: string[]): Promise<number> {
  loadDotEnv();
  let a: Args;
  try {
    a = parseArgs(argv);
  } catch (e) {
    err((e as Error).message);
    return 64;
  }
  try {
    switch (a.command) {
      case "status": return await status(a);
      case "stealth": return stealth(a);
      case "run":
      case "demo": return await run(a);
      case "register-identity": return await registerIdentityCmd(a);
      case "deploy-x402": return await deployX402Cmd(a);
      case "proof": return await proof(a);
      case "proxy": return await proxy(a);
      case "identity": return await identity(a);
      case "serve-demo": return await serveDemo(a);
      case "":
      case "help":
        out(HELP);
        return a.command === "help" || a.flags.has("--help") ? 0 : 64;
      default:
        err(`Unknown command: ${a.command}\n`);
        err(HELP);
        return 64;
    }
  } catch (e) {
    if (e instanceof KovoFailClosedError) {
      err(`Stopped: ${e.message}`);
      return 1;
    }
    err(`${(e as Error).name}: ${(e as Error).message}`);
    return 1;
  }
}
