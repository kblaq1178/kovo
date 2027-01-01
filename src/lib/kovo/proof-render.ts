import fs from "node:fs";
import path from "node:path";
import { bytesToHex } from "@noble/hashes/utils";
import { isLoopbackAddress, normalizeIp } from "./scrub";
import type { Check, LatencyStats, ProofReport } from "./proof";

const esc = (s: unknown) => String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const row = (cells: unknown[]) => `| ${cells.map(esc).join(" | ")} |`;
function table(head: string[], rows: unknown[][]): string {
  return [row(head), row(head.map(() => "---")), ...rows.map(row)].join("\n");
}
const result = (c: Check) => (c.pass === null ? "not claimed" : c.pass ? "pass" : "**FAIL**");
const ms = (s: LatencyStats | null) => (s ? `${s.minMs} / ${s.p50Ms} / ${s.p95Ms} / ${s.maxMs} ms (n=${s.samples})` : "**unmeasured**");
/** How a demo service treated X-Forwarded-For (trusted only when configured behind a tunnel or host). */
const trustText = (v: string | null | undefined) =>
  v === "trusted" ? "yes (configured: runs behind a tunnel or host)" : v === "not-trusted" ? "no" : "not reported";
const yes = (b: boolean | null | undefined) => (b === null || b === undefined ? "n/a" : b ? "yes" : "no");

export function renderProofMarkdown(r: ProofReport): string {
  const out: string[] = [];
  const p1 = r.part1_outboundFlows;
  const p2 = r.part2_sourceIp;
  const p3 = r.part3_bypassPrevention;
  const p4 = r.part4_latency;

  out.push(`# Kovo proof report`);
  out.push("");
  out.push(`- **Transport:** ${r.transport.label}`);
  out.push(`- **Generated:** ${r.generatedAt}`);
  out.push(`- **Runs per mode:** ${r.run.samples}`);
  out.push(`- **Chain data:** ${r.chainData.mockData ? "**MOCK** (not BNB Chain)" : `live (${r.chainData.rpcHosts.join(", ")})`}`);
  out.push("");
  if (r.chainData.mockData) {
    out.push(`> **Mock chain data.** ${r.chainData.detail} This report is a format and behaviour check only.`);
    out.push("");
  }
  if (r.transport.state === "harness") {
    out.push(`> **Not live Nym traffic.** This report was produced with the Local Mixnet Proxy Harness, a local test hop with simulated latency. It does not change the public IP address and does not claim a Nym exit IP.`);
    out.push("");
  }
  out.push(`> ${r.honesty}`);
  out.push("");

  out.push(`## Part 1. Outbound flows: mixnet or clearnet`);
  out.push("");
  out.push(table(
    ["Flow", "Task", "Route (With Kovo)", "Destinations", "Direct echo IP", "Kovo echo IP", "Completed (without / with)"],
    p1.flows.map((f) => [f.flow, f.task, f.route, f.destinations.join(", ") || "none (stopped)", f.directEchoIp ?? "unmeasured", f.kovoEchoIp ?? "unmeasured", `${yes(f.completed.direct)} / ${yes(f.completed.kovo)}`]),
  ));
  out.push("");
  out.push(`### Clearnet exceptions`);
  out.push("");
  out.push(table(["Exception", "Destination", "Reason"], p1.clearnetExceptions.map((e) => [e.expected ? e.name : `**${e.name}**`, e.destination, e.reason])));
  out.push("");
  out.push(`### Coverage`);
  out.push("");
  out.push(table(["Item", "Value"], [
    ["Transport", p1.coverage.transport],
    ["SOCKS5 with remote DNS (socks5h://)", yes(p1.coverage.socks5h)],
    ["DNS resolved at the proxy", yes(p1.coverage.remoteDns)],
    ["Kovo-mode requests through the proxy", p1.coverage.requestsThroughProxy],
    ["Local DNS queries for destinations", p1.coverage.localDnsQueries],
    ["Direct requests attempted in Kovo mode", p1.coverage.directEgressAttempts],
    ["DNS retries in the direct comparison (at most 2 per request; never in Kovo mode)", p1.coverage.directDnsRetries ?? 0],
    ["Headers removed in Kovo mode", p1.coverage.scrubbedHeaders.join(", ")],
  ]));
  out.push("");
  out.push(`**DNS check:** ${p1.dnsCheck.verdict}`);
  out.push("");

  out.push(`## Part 2. Source IP with and without the mixnet`);
  out.push("");
  out.push(table(["Direct IP", "Exit IP through Kovo", "Different", "Transport"], [[p2.directIp ?? "unmeasured", p2.exitIps.join(", ") || "unmeasured", yes(p2.differ), p2.transportLabel]]));
  out.push("");
  out.push(table(["Measured across all runs", "IPv4", "IPv6"], [
    ["Directly (the operator)", (p2.directIps ?? []).filter((x) => !x.includes(":")).join(", ") || "none", (p2.directIps ?? []).filter((x) => x.includes(":")).join(", ") || "none"],
    ["Through Kovo (exits)", (p2.exitIpsV4 ?? []).join(", ") || "none", (p2.exitIpsV6 ?? []).join(", ") || "none"],
  ]));
  if (p2.kovoAddressesSeen?.length) {
    out.push("");
    out.push("Addresses the seller and trade endpoint saw in Kovo mode, checked against the exits measured through Kovo:");
    out.push("");
    const grouped = new Map<string, { where: Set<string>; runs: number[]; verified: boolean }>();
    for (const a of p2.kovoAddressesSeen) {
      const g = grouped.get(a.ip) ?? { where: new Set<string>(), runs: [], verified: a.verifiedExit };
      g.where.add(a.where); g.runs.push(a.run); grouped.set(a.ip, g);
    }
    out.push(table(["Address", "Seen by", "Runs", "Measured Nym exit"], [...grouped].map(([ip, g]) => [ip, [...g.where].join(", "), [...new Set(g.runs)].join(", "), g.verified ? "yes" : "**NO**"])));
  }
  out.push("");
  out.push(`**${p2.ipIsolationClaimed ? "IP isolation: proven for this run." : "IP isolation: not claimed for this run."}** ${p2.honesty}`);
  out.push("");
  const ev = p2.evidence;
  out.push(`### Paid data (x402/B402): what the seller received`);
  out.push("");
  out.push(table(["Detail", "Without Kovo", "With Kovo"], [
    ["HTTP 402 challenge", yes(ev.paidData.direct?.http402), yes(ev.paidData.kovo?.http402)],
    ["Scheme", ev.paidData.direct?.scheme, ev.paidData.kovo?.scheme],
    ["Receipt verified", yes(ev.paidData.direct?.receiptVerified), yes(ev.paidData.kovo?.receiptVerified)],
    ["Payer the seller saw", ev.paidData.direct?.sellerPayer, ev.paidData.kovo?.sellerPayer],
    ["Caller IP the seller saw", ev.paidData.direct?.sellerCallerIp, ev.paidData.kovo?.sellerCallerIp],
    ["resource_url", ev.paidData.direct?.resourceUrl ?? "not sent", ev.paidData.kovo?.resourceUrl ?? "not sent"],
    ["description", ev.paidData.direct?.description ?? "not sent", ev.paidData.kovo?.description ?? "not sent"],
    ["reason", ev.paidData.direct?.reason ?? "not sent", ev.paidData.kovo?.reason ?? "not sent"],
    ["Settlement", settlementText(ev.paidData.direct), settlementText(ev.paidData.kovo)],
    ["Forwarding headers trusted by the seller", trustText(ev.paidData.direct?.forwardedHeaders), trustText(ev.paidData.kovo?.forwardedHeaders)],
  ]));
  out.push("");
  out.push(`### Chain reads (BSC JSON-RPC)`);
  out.push("");
  out.push(table(["Detail", "Without Kovo", "With Kovo"], [
    ["Account read", ev.rpc.direct ? `${ev.rpc.direct.account} (${ev.rpc.direct.accountRole})` : "n/a", ev.rpc.kovo ? `${ev.rpc.kovo.account} (${ev.rpc.kovo.accountRole})` : "n/a"],
    ["Mainnet chain ID / block", ev.rpc.direct?.mainnet ? `${ev.rpc.direct.mainnet.chainId} / ${ev.rpc.direct.mainnet.blockNumber}` : "n/a", ev.rpc.kovo?.mainnet ? `${ev.rpc.kovo.mainnet.chainId} / ${ev.rpc.kovo.mainnet.blockNumber}` : "n/a"],
    ["Testnet chain ID / block", ev.rpc.direct?.testnet ? `${ev.rpc.direct.testnet.chainId} / ${ev.rpc.direct.testnet.blockNumber}` : "n/a", ev.rpc.kovo?.testnet ? `${ev.rpc.kovo.testnet.chainId} / ${ev.rpc.kovo.testnet.blockNumber}` : "n/a"],
    ["ERC-8004 registry has code (mainnet)", yes(ev.rpc.direct?.mainnet?.registryHasCode), yes(ev.rpc.kovo?.mainnet?.registryHasCode)],
    ["PancakeSwap quote, 0.001 BNB to CAKE (wei)", ev.rpc.direct?.quoteAmountOut ?? "n/a", ev.rpc.kovo?.quoteAmountOut ?? "n/a"],
  ]));
  out.push("");
  out.push(`### Trade (PancakeSwap V2, BEP-322 submission)`);
  out.push("");
  out.push(table(["Detail", "Without Kovo", "With Kovo"], [
    ["Wallet that signed", ev.swap.direct?.signer ?? "n/a", ev.swap.kovo?.signer ?? "n/a"],
    ["Simulation succeeded", yes(ev.swap.direct?.simulationOk), yes(ev.swap.kovo?.simulationOk)],
    ["Balance override used in simulation", yes(ev.swap.direct?.balanceOverrideUsed), yes(ev.swap.kovo?.balanceOverrideUsed)],
    ["Gas limit from", ev.swap.direct?.gasSource ?? "n/a", ev.swap.kovo?.gasSource ?? "n/a"],
    ["Submission accepted (dry run)", yes(ev.swap.direct?.submissionAccepted), yes(ev.swap.kovo?.submissionAccepted)],
    ["Broadcast", broadcastText(ev.swap.direct), broadcastText(ev.swap.kovo)],
    ...(ev.swap.kovo?.onchain?.length ? ev.swap.kovo.onchain.map((t) => [t.label, "n/a", `${t.explorerUrl} (block ${t.blockNumber}, gas ${t.gasUsed})`]) : []),
    ["Forwarding headers trusted by the trade endpoint", trustText(ev.swap.direct?.forwardedHeaders), trustText(ev.swap.kovo?.forwardedHeaders)],
  ]));
  out.push("");

  out.push(`## Part 3. Routing bypass prevention`);
  out.push("");
  const ks = p3.killSwitch;
  out.push(`Lost-connection test: Kovo was pointed at the closed endpoint \`${ks.closedEndpoint}\` (reachable: ${yes(ks.endpointReachable)}) and the three full flows were run.`);
  out.push("");
  out.push(table(["Flow", "Refused", "Error", "Direct fallback"], ks.results.map((x) => [x.flow, yes(x.refused), x.errorName ?? "none", yes(x.directFallback)])));
  out.push("");
  out.push(`**Result: ${ks.summary}** (${ks.passed ? "pass" : "FAIL"})`);
  out.push("");
  out.push(table(["Check", "Result", "Detail"], [p3.dnsLeakCheck, ...p3.metadataLeakCheck, p3.directEgressCheck].map((c) => [c.name, result(c), c.detail])));
  out.push("");

  out.push(`## Part 4. Latency for three flows`);
  out.push("");
  out.push(`Transport: ${p4.transportLabel}. Each cell is min / median (p50) / p95 / max over completed runs. Flows without samples are marked **unmeasured**.`);
  out.push("");
  out.push(table(["Flow", "Without Kovo", "With Kovo", "Median overhead"], p4.flows.map((f) => [f.flow, ms(f.direct), ms(f.kovo), f.medianOverheadMs === null ? "**unmeasured**" : `${f.medianOverheadMs >= 0 ? "+" : ""}${f.medianOverheadMs} ms`])));
  out.push("");
  if (p4.onchain?.length) {
    out.push(`On-chain transactions on BSC Testnet, from broadcast to mined receipt, through ${p4.transportLabel} (With Kovo only):`);
    out.push("");
    out.push(table(["Transaction", "Without Kovo", "With Kovo"], p4.onchain.map((t) => [t.tx, "not sent (no on-chain baseline)", ms(t.kovo)])));
    out.push("");
  }
  for (const n of p4.notes ?? []) out.push(`- ${n}`);
  if (p4.notes?.length) out.push("");

  out.push(`## Summary of checks`);
  out.push("");
  out.push(table(["Check", "Result", "Detail"], r.summary.map((c) => [c.name, result(c), c.detail])));
  out.push("");

  out.push(`## Appendix: identity and funding`);
  out.push("");
  out.push(table(["Detail", "Without Kovo", "With Kovo"], r.appendix_identityAndFunding.rows.map((x) => [x.detail, x.direct, x.kovo])));
  out.push("");
  const fr = r.appendix_identityAndFunding.fundingReceipt;
  if (fr) {
    out.push(`**Privacy Pools funding (Simulated).** Commitment \`${fr.commitment}\`, nullifier hash \`${fr.nullifierHash}\`, association-set root \`${fr.associationSet.root}\` (${fr.associationSet.size} members), inclusion proof ${fr.inclusionProof.verified ? "verifies" : "fails"}. No deposit transaction: ${fr.note}`);
    out.push("");
  }
  out.push(`### What changed`);
  out.push("");
  out.push(table(["Detail", "Without Kovo", "With Kovo", "Changed"], r.whatChanged.map((c) => [c.detail, c.withoutKovo, c.withKovo, c.changed ? "yes" : "no"])));
  out.push("");
  out.push(`## Limits`);
  out.push("");
  for (const l of r.limits) out.push(`- ${l}`);
  out.push("");
  return out.join("\n");
}

export function reportToJson(r: ProofReport): string {
  return JSON.stringify(r, (_k, val) => (typeof val === "bigint" ? val.toString() : val), 2) + "\n";
}

/** Throws if any given secret (private key bytes) appears in the text, in any hex case. */
export function assertNoSecrets(text: string, secrets: Uint8Array[]): void {
  const t = text.toLowerCase();
  for (const s of secrets) {
    const hex = bytesToHex(s).toLowerCase();
    if (hex.length >= 32 && t.includes(hex)) throw new Error("Refusing to write the report: it contains private key material");
  }
}

export type ReportKind = "live-nym" | "harness";

/** Which folder a report belongs in, or why it cannot be written. */
export function reportKind(r: ProofReport): ReportKind {
  if (r.transport.state === "harness") return "harness";
  if (r.transport.state === "live-nym") {
    if (r.chainData?.mockData !== false) {
      throw new Error("Refusing to write a live Nym report: it uses mock chain data (or does not say where its chain data came from).");
    }
    const loop = [r.run.destinations.alphaUrl, r.run.destinations.bep322Url].filter((u) => {
      const h = new URL(u).hostname.replace(/^\[|\]$/g, "");
      return h === "localhost" || isLoopbackAddress(h);
    });
    if (loop.length) throw new Error(`Refusing to write a live Nym report: ${loop.join(", ")} is a loopback address that a Nym exit cannot reach. Set KOVO_PUBLIC_BASE_URL.`);
    if (!r.part2_sourceIp.ipIsolationClaimed) throw new Error("Refusing to write a live Nym report: not every flow's exit IP was proven to differ from the direct IP.");
    return "live-nym";
  }
  throw new Error(`Refusing to write a report: Kovo stopped every request (${r.transport.label}). Start the Nym client, or set KOVO_TRANSPORT=harness for a labelled harness run.`);
}

/** What a masked address reads as in saved reports. */
export const MASKED_IP = "operator-ip-masked";

const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Matches the address only as a whole token, so "1.2.3.4" never touches "21.2.3.45". */
// A "." next to the address belongs to a longer address only when a digit is on its other side,
// so "…instead of 102.89.34.17." (end of a sentence) is still matched.
const ipToken = (ip: string) => new RegExp(`(?<![0-9A-Fa-f:]|\\d\\.)${escapeRe(ip)}(?![0-9A-Fa-f:]|\\.\\d)`, "g");

/** Fully replaces every occurrence of the given IP addresses. */
export function redactIps(text: string, ips: string[]): string {
  let out = text;
  for (const ip of [...new Set(ips)].filter((x) => x && x.length >= 3)) out = out.replace(ipToken(ip), MASKED_IP);
  return out;
}

/** True if any of the addresses still appears as a whole token. */
export function containsIp(text: string, ips: string[]): boolean {
  return ips.filter((x) => x && x.length >= 3).some((ip) => ipToken(ip).test(text));
}

/** Every IPv4 or IPv6 address that appears in a text (for the reviewer's summary). */
export function listIps(text: string): string[] {
  const v4 = text.match(/(?<![0-9]|\d\.)(?:\d{1,3}\.){3}\d{1,3}(?![0-9]|\.\d)/g) ?? [];
  // IPv6, including compressed forms ("2001:db8::5"). Requiring "::" or at least four colons keeps
  // times such as 20:14:31 from being mistaken for addresses.
  const v6 = (text.match(/(?<![0-9A-Fa-f:.])[0-9A-Fa-f:]{2,39}(?![0-9A-Fa-f:])/g) ?? []).filter(
    (x) => /^[0-9A-Fa-f]{0,4}(:[0-9A-Fa-f]{0,4}){2,7}$/.test(x) && (x.includes("::") || (x.match(/:/g)?.length ?? 0) >= 4),
  );
  return [...new Set([...v4, ...v6])];
}

export interface PreparedReport {
  kind: ReportKind;
  dir: string;
  fileName: string;
  markdown: string;
  json: string;
  /** Every IP address left in the files after masking. */
  ipsLeft: string[];
  /** Addresses left that are neither measured exits nor loopback: the report must not be accepted. */
  unexpectedIps: string[];
}

/**
 * Renders and masks the report in memory and checks it, without writing anything.
 * Allowed addresses: the exits measured through the transport, and loopback. Everything else
 * left after masking is "unexpected" and the report must be rejected.
 */
export function prepareProofReport(r: ProofReport, opts: { reportsDir?: string; outDir?: string; secrets?: Uint8Array[]; redactIps?: string[] } = {}): PreparedReport {
  const kind = reportKind(r);
  // Runtime output folder (CLI only), not a bundled asset.
  const dir = path.resolve(/* turbopackIgnore: true */ opts.outDir ?? path.join(opts.reportsDir ?? "reports", kind));
  const parts = dir.split(/[\\/]+/);
  if (kind !== "live-nym" && parts.includes("live-nym")) throw new Error("Refusing to write a harness report into a live-nym folder.");
  if (kind === "live-nym" && parts.includes("harness")) throw new Error("Refusing to write a live Nym report into a harness folder.");
  // Masking happens after the comparison, so "Different: yes" stays true; only the operator's
  // own addresses are replaced in the saved files.
  const markdown = redactIps(renderProofMarkdown(r), opts.redactIps ?? []);
  const json = redactIps(reportToJson(r), opts.redactIps ?? []);
  assertNoSecrets(markdown, opts.secrets ?? []);
  assertNoSecrets(json, opts.secrets ?? []);
  if (containsIp(markdown, opts.redactIps ?? []) || containsIp(json, opts.redactIps ?? [])) {
    throw new Error("Refusing to write the report: a masked IP address is still present");
  }
  const allowed = new Set(r.part2_sourceIp.exitIps.map(normalizeIp));
  const ipsLeft = listIps(markdown + "\n" + json).map(normalizeIp).filter((ip, i, a) => a.indexOf(ip) === i);
  const unexpectedIps = ipsLeft.filter((ip) => !allowed.has(ip) && !isLoopbackAddress(ip));
  return { kind, dir, fileName: `kovo-proof-${kind}-${r.generatedAt.replace(/[:.]/g, "-")}`, markdown, json, ipsLeft, unexpectedIps };
}

/** Writes a prepared report to its folder (or to another folder, e.g. for a rejected copy). */
export function savePreparedReport(p: PreparedReport, dir = p.dir) {
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(/* turbopackIgnore: true */ dir, p.fileName);
  fs.writeFileSync(`${base}.md`, p.markdown);
  fs.writeFileSync(`${base}.json`, p.json);
  return { kind: p.kind, markdownPath: `${base}.md`, jsonPath: `${base}.json` };
}

/** Prepares, checks and writes. Throws (writing nothing) if any unexpected address is left. */
function settlementText(e: { settlement: string; settlementExplorerUrl?: string } | null | undefined): string {
  if (!e) return "n/a";
  if (e.settlement.startsWith("settled")) return `Settled on BSC Testnet and mined: ${e.settlementExplorerUrl ?? "?"}`;
  return "Payments are signed but not settled.";
}

function broadcastText(e: { broadcast: boolean; chainId?: number; explorerUrl?: string | null } | null | undefined): string {
  if (!e) return "n/a";
  if (!e.broadcast) return "no: signed dry run, not broadcast";
  return `yes: BSC Testnet (chain ${e.chainId ?? 97}), mined: ${e.explorerUrl ?? "?"}`;
}

export function writeProofReport(r: ProofReport, opts: { reportsDir?: string; outDir?: string; secrets?: Uint8Array[]; redactIps?: string[] } = {}) {
  const p = prepareProofReport(r, opts);
  if (p.unexpectedIps.length) throw new Error(`Refusing to write the report: ${p.unexpectedIps.length} IP address(es) are not measured exits`);
  return savePreparedReport(p);
}

/** Where an address appears in the report JSON, e.g. "part2_sourceIp.evidence.paidData.kovo.sellerCallerIp". */
export function jsonPathsOf(json: string, ip: string): string[] {
  const out: string[] = [];
  const walk = (v: unknown, p: string) => {
    if (typeof v === "string") { if (containsIp(v, [ip])) out.push(p); return; }
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}.${i}`));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, p ? `${p}.${k}` : k);
  };
  walk(JSON.parse(json), "");
  return out;
}

/** A network prefix only (IPv4 /16, IPv6 /32), so an unverified address can be discussed without printing it. */
export function ipPrefix(ip: string): string {
  if (ip.includes(":")) return `${ip.split(":").slice(0, 2).join(":")}::/32 (IPv6)`;
  return `${ip.split(".").slice(0, 2).join(".")}.0.0/16 (IPv4)`;
}
