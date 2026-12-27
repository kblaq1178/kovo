"use client";

import { useEffect, useState } from "react";
import { DotArt } from "./DotArt";
import { FONT } from "./bitmaps";
import { download, useKovo } from "./KovoProvider";

const PARTS = [
  { n: "1", title: "Which route each request took", body: "Paid data, chain reads and trades, each with its route. Every clearnet exception is listed with its reason." },
  { n: "2", title: "The IP address each service saw", body: "With and without Kovo. Only a live Nym run can show a different address." },
  { n: "3", title: "What happens when the connection is lost", body: "Kovo is pointed at a closed connection and runs all three tasks." },
  { n: "4", title: "How long each request took", body: "Three runs per task, with and without Kovo." },
];
const TASK = { "paid-data": "Market data", rpc: "Chain reads", swap: "Trade" } as const;

export function ProofParts() {
  const { report, reportPhase, reportError, reportStartedAt, runReport, kill } = useKovo();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (reportPhase !== "running") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [reportPhase]);
  const r = report?.report;
  const results = [
    r ? `${r.part1_outboundFlows.flows.filter((f) => f.completed.kovo).length} of 3 tasks through the ${r.transport.liveNym ? "Nym mixnet" : "test connection"}; ${r.part1_outboundFlows.clearnetExceptions.length} clearnet exceptions listed` : null,
    r ? (r.part2_sourceIp.ipIsolationClaimed ? `Services saw ${r.part2_sourceIp.exitIps.join(", ")} instead of ${r.part2_sourceIp.directIp}` : `Not hidden in this run (${r.transport.label})`) : null,
    (r?.part3_bypassPrevention.killSwitch ?? kill)?.summary ?? null,
    null,
  ];
  const elapsed = reportStartedAt ? Math.round((now - reportStartedAt) / 1000) : 0;

  return (
    <>
      <ol className="parts">
        {PARTS.map((p, i) => (
          <li key={p.n}>
            <DotArt rows={FONT[p.n]!} pitch={9} r={3.4} colors={{ "#": "#FFFFFF" }} />
            <h3>{p.title}</h3>
            <p>{p.body}</p>
            {i < 3 && <div className="res">{results[i] ?? (i === 2 ? "Testing…" : "Generate the report to fill this in.")}</div>}
            {i === 3 && (
              r ? (
                <details className="res">
                  <summary>Show timings ({r.part4_latency.transportLabel})</summary>
                  <table className="t">
                    <thead><tr><th scope="col">Task</th><th scope="col">Without</th><th scope="col">With</th></tr></thead>
                    <tbody>
                      {r.part4_latency.flows.map((f) => (
                        <tr key={f.flow}><td>{TASK[f.flow]}</td><td>{f.direct ? `${f.direct.p50Ms.toLocaleString("en-US")} ms` : "unmeasured"}</td><td>{f.kovo ? `${f.kovo.p50Ms.toLocaleString("en-US")} ms` : "unmeasured"}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              ) : <div className="res">Generate the report to measure.</div>
            )}
          </li>
        ))}
      </ol>
      <div className="proof-actions">
        <button className="btn" type="button" onClick={() => void runReport()} disabled={reportPhase === "running"}>
          {reportPhase === "running" ? "Writing the report…" : r ? "Generate it again" : "Generate the report"}
        </button>
        <button className="btn" type="button" disabled={!report} onClick={() => report && download(report.markdown, `${report.fileBase}.md`, "text/markdown")}>Download Markdown</button>
        <button className="btn" type="button" disabled={!report} onClick={() => report && download(report.json, `${report.fileBase}.json`, "application/json")}>Download JSON</button>
      </div>
      <p className="progress" aria-live="polite">
        {reportPhase === "running" && `Running the three tasks without and with Kovo, three times each, then the lost-connection test… ${elapsed} s`}
        {reportPhase === "error" && `The report could not be written: ${reportError}`}
        {reportPhase === "done" && r && `Report written on ${r.transport.label}${r.chainData.mockData ? ", with mock chain data (test setup)" : ""}.`}
      </p>
    </>
  );
}
