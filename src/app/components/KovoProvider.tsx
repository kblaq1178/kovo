"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { DemoSnapshot } from "../../server/site";
import type { KillSwitchResult } from "../../lib/kovo/transport";
import type { ProofReport } from "../../lib/kovo/proof";

export interface ReportResult { report: ProofReport; markdown: string; json: string; fileBase: string }
interface JobView { id: string; status: "running" | "done" | "error"; progress: string; error: string | null; result: ReportResult | null }
type Phase = "idle" | "running" | "done" | "error";

interface KovoState {
  snapshot: DemoSnapshot | null;
  demoPhase: Phase;
  demoError: string | null;
  runDemo(): Promise<void>;
  kill: KillSwitchResult | null;
  killPhase: Phase;
  runKill(): Promise<void>;
  report: ReportResult | null;
  reportPhase: Phase;
  reportError: string | null;
  reportStartedAt: number | null;
  reportProgress: string;
  runReport(): Promise<ReportResult | null>;
}

const Ctx = createContext<KovoState | null>(null);

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `Request failed (${res.status})`);
  return body as T;
}

export function KovoProvider({ children }: { children: React.ReactNode }) {
  const [snapshot, setSnapshot] = useState<DemoSnapshot | null>(null);
  const [demoPhase, setDemoPhase] = useState<Phase>("idle");
  const [demoError, setDemoError] = useState<string | null>(null);
  const [kill, setKill] = useState<KillSwitchResult | null>(null);
  const [killPhase, setKillPhase] = useState<Phase>("idle");
  const [report, setReport] = useState<ReportResult | null>(null);
  const [reportPhase, setReportPhase] = useState<Phase>("idle");
  const [reportError, setReportError] = useState<string | null>(null);
  const [reportStartedAt, setReportStartedAt] = useState<number | null>(null);
  const [reportProgress, setReportProgress] = useState("");
  const started = useRef(false);

  const load = useCallback(async (fresh: boolean) => {
    setDemoPhase("running");
    setDemoError(null);
    try {
      setSnapshot(await call<DemoSnapshot>("/api/demo", fresh ? { method: "POST", body: JSON.stringify({ mode: "both" }) } : undefined));
      setDemoPhase("done");
    } catch (e) {
      setDemoError((e as Error).message);
      setDemoPhase("error");
    }
  }, []);

  const runKill = useCallback(async () => {
    setKillPhase("running");
    try {
      setKill(await call<KillSwitchResult>("/api/lost-connection", { method: "POST" }));
      setKillPhase("done");
    } catch {
      setKillPhase("error");
    }
  }, []);

  const runReport = useCallback(async () => {
    setReportPhase("running");
    setReportError(null);
    setReportStartedAt(Date.now());
    setReportProgress("Starting…");
    try {
      // Start in the background, then collect the finished report.
      let job = await call<JobView>("/api/report", { method: "POST", body: JSON.stringify({ samples: 3 }) });
      const deadline = Date.now() + 10 * 60_000;
      while (job.status === "running") {
        if (Date.now() > deadline) throw new Error("The report is taking too long. Try again later.");
        await new Promise((r) => setTimeout(r, 2000));
        job = await call<JobView>(`/api/report?job=${encodeURIComponent(job.id)}`);
        setReportProgress(job.progress);
      }
      if (job.status === "error" || !job.result) throw new Error(job.error ?? "The report could not be written.");
      setReport(job.result);
      setReportPhase("done");
      return job.result;
    } catch (e) {
      setReportError((e as Error).message);
      setReportPhase("error");
      return null;
    }
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void load(false);
    void runKill();
  }, [load, runKill]);

  return (
    <Ctx.Provider value={{ snapshot, demoPhase, demoError, runDemo: () => load(true), kill, killPhase, runKill, report, reportPhase, reportError, reportStartedAt, reportProgress, runReport }}>
      {children}
    </Ctx.Provider>
  );
}

export function useKovo(): KovoState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useKovo must be used inside KovoProvider");
  return v;
}

/** Saves text as a file in the browser. */
export function download(text: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
