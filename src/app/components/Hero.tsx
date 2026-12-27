"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { heroCopy } from "./hero-copy";
import { useKovo } from "./KovoProvider";
import { Scene, type SceneLayout, type SceneMode } from "./scene";

const MODES: { id: SceneMode; label: string }[] = [
  { id: "with", label: "With Kovo" },
  { id: "without", label: "Without Kovo" },
  { id: "down", label: "Nym down" },
];

export function HeroScene({ initialMode = "with" }: { initialMode?: SceneMode }) {
  const { snapshot, demoPhase, demoError, runDemo, kill } = useKovo();
  const [mode, setMode] = useState<SceneMode>(initialMode);
  const [layout, setLayout] = useState<SceneLayout | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<Scene | null>(null);

  useEffect(() => {
    const m = new URLSearchParams(location.search).get("mode");
    if (m === "with" || m === "without" || m === "down") setMode(m);
  }, []);
  useEffect(() => {
    scene.current = new Scene(canvas.current!, host.current!, setLayout, mode);
    return () => scene.current?.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => scene.current?.setMode(mode), [mode]);

  const c = useMemo(() => heroCopy(snapshot, mode, kill), [snapshot, mode, kill]);
  const pos = (k: keyof SceneLayout["anchors"]) => {
    const a = layout?.anchors[k];
    return a ? { left: a.x, top: a.y, transform: `translate(${a.tx}%, ${a.ty}%)` } : { visibility: "hidden" as const };
  };

  return (
    <div className="scene-wrap" data-mode={mode}>
      <div className="tabs-row">
        <div className="seg" role="group" aria-label="Show the agent">
          {MODES.map((m) => (
            <button key={m.id} type="button" aria-pressed={mode === m.id} onClick={() => setMode(m.id)}>{m.label}</button>
          ))}
        </div>
        <button type="button" className="linkish" onClick={() => void runDemo()} disabled={demoPhase === "running"}>
          {demoPhase === "running" && snapshot ? "Starting a new session…" : "New session"}
        </button>
      </div>
      <p className="conn" aria-live="polite"><b>{c.conn.strong}</b>{c.conn.rest}</p>
      {demoError && <p className="conn error">The demo could not run: {demoError}</p>}
      {c.note && <p className="conn small">{c.note}</p>}

      <div className={`scene${layout?.mobile ? " is-mobile" : ""}`} ref={host}>
        <canvas ref={canvas} role="img" aria-label="Your agent's requests travel to a data seller, a BSC RPC node and a trade endpoint. The orange cut separates the public identity from the spending wallet." />
        <div className="stag agent" style={pos("agent")}>Your agent</div>
        <div className="stag pin" style={pos("identity")}><small>{c.identity.title}</small><b>{c.identity.value}</b></div>
        <div className={`stag pin${c.wallet ? "" : " hide"}`} style={pos("wallet")}><small>{c.wallet?.title ?? ""}</small><b>{c.wallet?.value ?? ""}</b></div>
        <div className={`stag field${c.field ? "" : " hide"}`} style={pos("field")}><b>{c.field?.title ?? ""}</b><small>{c.field?.value ?? ""}</small></div>
        {(["svc0", "svc1", "svc2"] as const).map((k, i) => (
          <div key={k} className="stag svc" style={pos(k)}>
            {layout?.mobile ? ["Data seller", "BSC RPC", "Trades"][i] : ["Data seller", "BSC RPC node", "Trade endpoint"][i]}
            <span>{["x402 / B402", "mainnet and testnet", "BEP-322"][i]}</span>
          </div>
        ))}
        {(["saw0", "saw1", "saw2"] as const).map((k, i) => (
          <div key={k} className={`stag pin saw${c.saw[i]!.changed ? " changed" : ""}`} style={pos(k)}>
            <small>{c.saw[i]!.label}</small>
            <b><i className="kmark" aria-hidden="true" />{c.saw[i]!.value}</b>
          </div>
        ))}
      </div>

      <div className="sees-m">
        <h3>What services see</h3>
        <dl>
          {c.list.map((r) => (
            <div key={r.label} className="row"><dt>{r.label}</dt><dd>{r.changed && <i className="kmark" aria-label="changed" />}{r.value}</dd></div>
          ))}
        </dl>
      </div>
    </div>
  );
}

export function NavStatus() {
  const { snapshot } = useKovo();
  const label = !snapshot ? "Checking…" : !snapshot.transport.usable ? "Stopped" : snapshot.transport.state === "live-nym" ? "Live Nym" : "Test connection";
  return <span className="nav-status">{label}</span>;
}
