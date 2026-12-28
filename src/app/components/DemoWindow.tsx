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
  // Only present when the With-Kovo payment settled, or the trade was broadcast, on BSC Testnet.
  "Payment",
  "Trade",
];
const shortIfAddress = (v: string) =>
  /^0x[0-9a-fA-F]{40}$/.test(v) ? short(v) : v.replace(/0x[0-9a-fA-F]{64}/g, (h) => `${h.slice(0, 10)}…${h.slice(-6)}`);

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
  const transportNote = snapshot?.transport.state === "harness" ? "Not Nym; IP not hidden" : snapshot?.transport.state === "live-nym" ? "Services see a Nym exit" : "";
  const state = (ok: boolean, refused: boolean) => (refused ? "Stopped, nothing sent" : ok ? "Done" : "Failed");

  return (
    <div className="window" aria-busy={demoPhase === "running"}>
      {/* Mobile only: the transport label, which the hidden sidebar shows on desktop. */}
      <p className="transport-strip">
        <b>{snapshot?.transport.label ?? "Checking the connection…"}</b>
        {transportNote && <span>{transportNote}</span>}
        {snapshot?.mockChainData && <span>Mock chain data: test setup, not BNB Chain</span>}
      </p>
      <div className="side" role="tablist" aria-label="Demo views">
        <div className="brand"><DotArt rows={logoRows()} pitch={3} r={1.2} /></div>
        <button role="tab" aria-selected={tab === "cmp"} onClick={() => setTab("cmp")}>What changed <span className="muted">{snapshot ? changedCount : ""}</span></button>
        <button role="tab" aria-selected={tab === "tasks"} onClick={() => setTab("tasks")}>Tasks <span className="muted">3</span></button>
        <button role="tab" aria-selected={tab === "lost"} onClick={() => setTab("lost")}>Lost connection</button>
        <div className="meta">
          <b>{snapshot ? short(snapshot.identity) : "…"}</b>Public identity (ERC-8004)<br /><br />
          <b>{snapshot ? short(snapshot.kovo.wallet) : "…"}</b>Spending wallet this session (ERC-5564)<br /><br />
          <b>{snapshot?.transport.label ?? "…"}</b>{transportNote}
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
                    <td>{detailLabel(c.detail)}</td>
                    <td><Value v={shortIfAddress(c.withoutKovo)} /></td>
                    <td>{c.changed && <i className="kmark" aria-label="changed" />}<Value v={shortIfAddress(c.withKovo)} /></td>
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
                  ["Buying market data", "paidData", snapshot.kovo.payment?.settled ? "Settled on BSC Testnet and mined." : "Payments are signed but not settled."],
                  ["Checking BNB Chain", "rpc", snapshot.kovo.blockNumber ? `Block ${snapshot.kovo.blockNumber.toLocaleString("en-US")}` : ""],
                  ["Preparing a trade", "swap", snapshot.kovo.trade?.broadcast ? "Broadcast on BSC Testnet and mined." : "Signed dry run, not broadcast."],
                ] as const).map(([name, key, note]) => (
                  <tr key={name}>
                    <td>{name}</td>
                    <td>{state(snapshot.direct.ok[key], false)}</td>
                    <td>{state(snapshot.kovo.ok[key], snapshot.kovo.refused)}<span className="muted small"> {note}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {snapshot?.kovo.trade?.broadcast && snapshot.kovo.trade.txs.length > 0 && (
              <div className="txlist">
                <p className="muted small">
                  {snapshot.kovo.payment?.settled
                    ? "BSC Testnet transactions, With Kovo (test funds only; Without Kovo, the payment stays signed but not settled and the trade a signed dry run):"
                    : "BSC Testnet transactions, With Kovo (test funds only; the Without-Kovo trade stays a signed dry run):"}
                </p>
                <ul>
                  {snapshot.kovo.trade.txs.map((t) => (
                    <li key={t.txHash}>
                      <span>{t.label}</span>
                      <a href={t.explorerUrl} target="_blank" rel="noopener noreferrer">{`${t.txHash.slice(0, 10)}…${t.txHash.slice(-6)}`}</a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {snapshot?.liveTx?.notice && <p className="muted small txnote">{snapshot.liveTx.notice}</p>}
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

/** Row labels in plain words; the report keeps the field names (resource_url). */
function detailLabel(detail: string): string {
  if (detail.startsWith("resource_url ")) return `Resource URL ${detail.slice("resource_url ".length)}`;
  return detail[0]!.toUpperCase() + detail.slice(1);
}

/** A table value; a long token with no spaces (a URL or address) may break anywhere. */
function Value({ v }: { v: string }) {
  return /\S{16,}/.test(v) ? <span className="long">{v}</span> : <>{v}</>;
}
