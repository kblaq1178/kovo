/**
 * The saved live Nym report (reports/live-nym/), committed unchanged after review. The website
 * links to it and shows a short summary read from its JSON.
 */
import fs from "node:fs";
import path from "node:path";

export const LIVE_REPORT_FILE = /^kovo-proof-live-nym-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z\.(md|json)$/;

/** Where saved live reports live. KOVO_LIVE_REPORTS_DIR overrides it (tests only). */
export function liveReportsDir(): string {
  return process.env.KOVO_LIVE_REPORTS_DIR || path.join(/* turbopackIgnore: true */ process.cwd(), "reports", "live-nym");
}

export interface LiveReportSummary {
  base: string;
  markdownFile: string;
  jsonFile: string;
  generatedAt: string;
  transportLabel: string;
  runsPerMode: number;
  checks: { name: string; pass: boolean | null }[];
  lostConnection: string;
  exitIps: string[];
  medians: { flow: string; directMs: number | null; kovoMs: number | null }[];
  chainData: string;
}

/** The newest live report pair (Markdown and JSON both present), or null. Never throws. */
export function latestLiveReport(dir = liveReportsDir()): LiveReportSummary | null {
  try {
    const names = fs.readdirSync(dir).filter((n) => LIVE_REPORT_FILE.test(n));
    const bases = names.filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5)).filter((b) => names.includes(`${b}.md`)).sort();
    const base = bases.at(-1);
    if (!base) return null;
    const r = JSON.parse(fs.readFileSync(path.join(/* turbopackIgnore: true */ dir, `${base}.json`), "utf8"));
    if (r?.kind !== "kovo-proof-report" || r?.transport?.state !== "live-nym") return null;
    return {
      base,
      markdownFile: `${base}.md`,
      jsonFile: `${base}.json`,
      generatedAt: String(r.generatedAt ?? ""),
      transportLabel: String(r.transport?.label ?? ""),
      runsPerMode: Number(r.run?.samples ?? 0),
      checks: (r.summary ?? []).map((c: { name: string; pass: boolean | null }) => ({ name: String(c.name), pass: c.pass ?? null })),
      lostConnection: String(r.part3_bypassPrevention?.killSwitch?.summary ?? ""),
      exitIps: (r.part2_sourceIp?.exitIps ?? []).map(String),
      medians: (r.part4_latency?.flows ?? []).map((f: { flow: string; direct: { p50Ms: number } | null; kovo: { p50Ms: number } | null }) => ({
        flow: String(f.flow),
        directMs: f.direct?.p50Ms ?? null,
        kovoMs: f.kovo?.p50Ms ?? null,
      })),
      chainData: String(r.chainData?.source ?? "unknown"),
    };
  } catch {
    return null;
  }
}

/** Reads one saved report file by exact name; null for anything else. */
export function readLiveReportFile(name: string, dir = liveReportsDir()): string | null {
  if (!LIVE_REPORT_FILE.test(name)) return null;
  try {
    return fs.readFileSync(path.join(/* turbopackIgnore: true */ dir, name), "utf8");
  } catch {
    return null;
  }
}
