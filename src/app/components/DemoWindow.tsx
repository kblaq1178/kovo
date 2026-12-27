"use client";

import { useState } from "react";
import { DotArt } from "./DotArt";
import { logoRows } from "./bitmaps";
import { download, useKovo } from "./KovoProvider";
import { short } from "./hero-copy";

const ROWS = [
  "Wallet used to pay",
  "Wallet used to sign the trade",
  "description the seller received",
  "reason the seller received",
  "resource_url the seller received",
  "Identifying headers the seller received",
  "IP address the seller saw",
];
const shortIfAddress = (v: string) => (/^0x[0-9a-fA-F]{40}$/.test(v) ? short(v) : v);

export function DemoActions() {
  const { runDemo, demoPhase, runKill, killPhase, runReport, reportPhase, report } = useKovo();
  return (
    <div className="demo-actions">
      <button className="btn btn-main" type="button" onClick={() => void runDemo()} disabled={demoPhase === "running"}>
        {demoPhase === "running" ? "Running the tasks…" : "Run the demo"}
      </button>
      <button className="btn" type="button" onClick={() => void runKill()} disabled={killPhase === "running"}>
        {killPhase === "running" ? "Testing…" : "Test a lost connection"}
      </button>
      <button
        className="btn"
        type="button"
        disabled={reportPhase === "running"}
        onClick={async () => {
          const r = report ?? (await runReport());
          if (r) download(r.markdown, `${r.fileBase}.md`, "text/markdown");
        }}
      >
        {reportPhase === "running" ? "Writing the report…" : "Download the report"}
      </button>
    </div>
  );
}

export function DemoWindow() {
  const { snapshot, kill, demoPhase } = useKovo();
  const [tab, setTab] = useState<"cmp" | "tasks" | "lost">("cmp");
  const changes = snapshot ? ROWS.map((d) => snapshot.changes.find((c) => c.detail === d)).filter((c) => !!c) : [];
  const changedCount = changes.filter((c) => c.changed).length;
  const state = (ok: boolean, refused: boolean) => (refused ? "Stopped, nothing sent" : ok ? "Done" : "Failed");

  return (
    <div className="window" aria-busy={demoPhase === "running"}>
      <div className="side" role="tablist" aria-label="Demo views">
        <div className="brand"><DotArt rows={logoRows()} pitch={3} r={1.2} /></div>
        <button role="tab" aria-selected={tab === "cmp"} onClick={() => setTab("cmp")}>What changed <span className="muted">{snapshot ? changedCount : ""}</span></button>
        <button role="tab" aria-selected={tab === "tasks"} onClick={() => setTab("tasks")}>Tasks <span className="muted">3</span></button>
        <button role="tab" aria-selected={tab === "lost"} onClick={() => setTab("lost")}>Lost connection</button>
        <div className="meta">
          <b>{snapshot ? short(snapshot.identity) : "…"}</b>Public identity (ERC-8004)<br /><br />
          <b>{snapshot ? short(snapshot.kovo.wallet) : "…"}</b>Spending wallet this session (ERC-5564)<br /><br />
          <b>{snapshot?.transport.label ?? "…"}</b>{snapshot?.transport.state === "harness" ? "Not Nym; IP not hidden" : snapshot?.transport.state === "live-nym" ? "Services see a Nym exit" : ""}
          {snapshot?.mockChainData && <><br /><br /><b>Mock chain data</b>Test setup, not BNB Chain</>}
        </div>
      </div>
      <div className="pane">
        {tab === "cmp" && (
          <div>
            <div className="pane-head"><h3>What changed</h3><span>{snapshot ? `Run at ${new Date(snapshot.ranAt).toLocaleTimeString()}` : "Running…"}</span></div>
            <table className="t">
              <thead><tr><th scope="col">Detail</th><th scope="col">Without Kovo</th><th scope="col">With Kovo</th></tr></thead>
              <tbody>
                {!snapshot && <tr><td colSpan={3}>Running the three tasks without and with Kovo…</td></tr>}
                {changes.map((c) => (
                  <tr key={c.detail}>
                    <td>{c.detail[0]!.toUpperCase() + c.detail.slice(1)}</td>
                    <td>{shortIfAddress(c.withoutKovo)}</td>
                    <td>{c.changed && <i className="kmark" aria-label="changed" />}{shortIfAddress(c.withKovo)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {tab === "tasks" && (
          <div>
            <div className="pane-head"><h3>Tasks</h3><span>Without Kovo / With Kovo</span></div>
            <table className="t">
              <thead><tr><th scope="col">Task</th><th scope="col">Without Kovo</th><th scope="col">With Kovo</th></tr></thead>
              <tbody>
                {snapshot && ([
                  ["Buying market data", "paidData", "Payments are signed but not settled."],
                  ["Checking BNB Chain", "rpc", snapshot.kovo.blockNumber ? `Block ${snapshot.kovo.blockNumber.toLocaleString("en-US")}` : ""],
                  ["Preparing a trade", "swap", "Signed dry run, not broadcast."],
                ] as const).map(([name, key, note]) => (
                  <tr key={name}>
                    <td>{name}</td>
                    <td>{state(snapshot.direct.ok[key], false)}</td>
                    <td>{state(snapshot.kovo.ok[key], snapshot.kovo.refused)}<span className="muted small"> {note}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {tab === "lost" && (
          <div>
            <div className="pane-head"><h3>Lost connection</h3><span>Kovo pointed at a closed connection</span></div>
            <div className="stoprow muted head"><span>Task</span><span>Refused</span><span>Sent directly</span></div>
            {kill?.results.map((r) => (
              <div className="stoprow" key={r.flow}><span>{r.description.split(" (")[0]}</span><span>{r.refused ? "Yes" : "No"}</span><span>{r.directFallback ? "Yes" : "No"}</span></div>
            ))}
            <div className="bigresult">{kill ? kill.summary : "Testing…"}</div>
          </div>
        )}
      </div>
    </div>
  );
}
