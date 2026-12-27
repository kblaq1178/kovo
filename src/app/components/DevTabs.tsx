"use client";

import { useState } from "react";

const CMDS = {
  win: { label: "Windows PowerShell", install: "npm install\nnpm run kovo -- status", nym: ".\\scripts\\start-nym-wsl.ps1\nnpm run proxy", nymHead: "Start Nym (WSL2), then the local proxy" },
  nix: { label: "Linux and macOS", install: "npm install\nnpm run kovo -- status", nym: "bash scripts/start-nym.sh\nnpm run proxy", nymHead: "Start Nym, then the local proxy" },
};

export function DevTabs() {
  const [os, setOs] = useState<keyof typeof CMDS>("win");
  const c = CMDS[os];
  return (
    <div>
      <div className="seg" role="tablist" aria-label="Operating system">
        {(Object.keys(CMDS) as (keyof typeof CMDS)[]).map((k) => (
          <button key={k} role="tab" aria-selected={os === k} onClick={() => setOs(k)}>{CMDS[k].label}</button>
        ))}
      </div>
      <p className="codehead">Install and check</p>
      <pre>{c.install}</pre>
      <p className="codehead">{c.nymHead}</p>
      <pre>{c.nym}</pre>
    </div>
  );
}
