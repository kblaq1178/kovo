/**
 * What the hero says in each mode, computed from a real run. Pure, so the honesty rules can be
 * tested: the test connection never claims a Nym exit IP; a stopped transport says nothing was
 * sent; cut marks appear only on values that really changed.
 */
import type { DemoSnapshot } from "../../server/site";
import type { KillSwitchResult } from "../../lib/kovo/transport";
import type { SceneMode } from "./scene";

export const short = (a: string | null | undefined) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "unknown");

export interface Line { strong: string; rest: string }
export interface Saw { label: string; value: string; changed: boolean }
export interface Tag { title: string; value: string }
export interface HeroCopy {
  conn: Line;
  note: string | null;
  field: Tag | null;
  identity: Tag;
  wallet: Tag | null;
  saw: [Saw, Saw, Saw];
  list: { label: string; value: string; changed: boolean }[];
  navStatus: string;
}

const SAW = ["Data seller saw", "BSC RPC node saw", "Trade endpoint saw"] as const;

export function heroCopy(s: DemoSnapshot | null, mode: SceneMode, kill: KillSwitchResult | null): HeroCopy {
  const state = s?.transport.state;
  const live = state === "live-nym";
  const harness = state === "harness";
  const stopped = !!s && !s.transport.usable;
  const kovoStopped = !!s && (stopped || s.kovo.refused);
  const navStatus = mode === "down" || stopped ? "Stopped" : live ? "Live Nym" : harness ? "Test connection" : "Connecting";
  const note = s?.mockChainData ? "Chain data in this run came from a local mock node, not BNB Chain." : null;
  const identity: Tag = { title: mode === "without" ? "Public identity pays and signs" : "Public identity", value: s ? short(s.identity) : "Loading…" };

  if (!s) {
    const wait: Saw = { label: "", value: "Running the three tasks…", changed: false };
    return {
      conn: { strong: "Running the demo.", rest: " The page fills in with real results in a few seconds." },
      note: null, field: mode === "without" ? null : { title: "Private network", value: "Checking the connection…" },
      identity, wallet: mode === "without" ? null : { title: "Spending wallet", value: "Creating…" },
      saw: SAW.map((label) => ({ ...wait, label })) as [Saw, Saw, Saw],
      list: ["IP address", "Wallet used", "Payment details", "On-chain activity"].map((label) => ({ label, value: "Running…", changed: false })),
      navStatus,
    };
  }

  const d = s.direct, k = s.kovo;
  const dDetails = [d.seller?.reason && `“${d.seller.reason}”`, d.seller?.description && "what it was buying"].filter(Boolean).join(" and ");
  const kDetailsSent = !!(k.seller && (k.seller.reason || k.seller.description || k.seller.resourceUrl));
  const wallet: Tag | null = mode === "without" ? null : { title: "Spending wallet, new this session", value: short(k.wallet) };

  if (mode === "without") {
    return {
      conn: { strong: "Direct.", rest: " Requests leave from this computer's IP address, paid and signed by the public identity." },
      note, field: null, identity, wallet,
      saw: [
        { label: SAW[0], value: `${short(d.seller?.payer)}${d.seller?.reason ? ` and “${d.seller.reason}”` : ""}`, changed: false },
        { label: SAW[1], value: `${d.egressIp ?? "unmeasured"}, the direct IP`, changed: false },
        { label: SAW[2], value: `A trade signed by ${short(d.swapSigner)}`, changed: false },
      ],
      list: [
        { label: "IP address", value: `${d.egressIp ?? "unmeasured"}, the direct IP`, changed: false },
        { label: "Wallet used", value: `${short(d.wallet)}, the public identity`, changed: false },
        { label: "Payment details", value: dDetails || "none", changed: false },
        { label: "On-chain activity", value: "Trades signed by the public identity", changed: false },
      ],
      navStatus,
    };
  }

  if (mode === "down") {
    const nothing = (label: string): Saw => ({ label, value: "Nothing sent", changed: true });
    return {
      conn: { strong: "Nym unreachable.", rest: kill ? ` Lost-connection test: ${kill.summary}. Nothing went out directly.` : " Kovo stops every request instead of sending it directly." },
      note: null, field: { title: "Nym unreachable", value: "Requests stopped at the cut" }, identity, wallet,
      saw: [nothing(SAW[0]), nothing(SAW[1]), nothing(SAW[2])],
      list: ["IP address", "Wallet used", "Payment details", "On-chain activity"].map((label) => ({ label, value: "Nothing sent", changed: true })),
      navStatus,
    };
  }

  // mode === "with"
  const field: Tag = live
    ? { title: "Nym mixnet", value: "Hides your IP address" }
    : harness
      ? { title: "Test connection", value: "Stands in for Nym. It does not hide your IP." }
      : { title: s.transport.label, value: "Requests stopped" };
  const conn: Line = live
    ? { strong: "Live Nym Mixnet.", rest: " Requests leave through a Nym exit." }
    : harness
      ? { strong: "Local test connection, not Nym.", rest: " Wallet and payment protection are real; your IP is not hidden here." }
      : { strong: `${s.transport.label}.`, rest: " Kovo stopped every request; nothing went out directly." };
  if (kovoStopped) {
    const nothing = (label: string): Saw => ({ label, value: "Nothing sent: Kovo stopped", changed: true });
    return {
      conn, note, field, identity, wallet,
      saw: [nothing(SAW[0]), nothing(SAW[1]), nothing(SAW[2])],
      list: ["IP address", "Wallet used", "Payment details", "On-chain activity"].map((label) => ({ label, value: "Nothing sent", changed: true })),
      navStatus,
    };
  }
  const ipChanged = live && !!k.egressIp && k.egressIp !== d.egressIp;
  const ipValue = live ? `${k.egressIp ?? "unmeasured"}, a Nym exit` : `${k.egressIp ?? "unmeasured"}, not hidden (test connection)`;
  return {
    conn, note, field, identity, wallet,
    saw: [
      { label: SAW[0], value: `${short(k.seller?.payer)}, ${kDetailsSent ? "with payment details" : "no payment details"}`, changed: k.seller?.payer !== d.seller?.payer || (!kDetailsSent && !!dDetails) },
      { label: SAW[1], value: ipValue, changed: ipChanged },
      { label: SAW[2], value: `A trade signed by ${short(k.swapSigner)}`, changed: k.swapSigner !== d.swapSigner },
    ],
    list: [
      { label: "IP address", value: ipValue, changed: ipChanged },
      { label: "Wallet used", value: `${short(k.wallet)}, new this session`, changed: k.wallet !== d.wallet },
      { label: "Payment details", value: kDetailsSent ? "Sent" : "Removed", changed: !kDetailsSent && !!dDetails },
      { label: "On-chain activity", value: "Public, but under the new wallet", changed: k.swapSigner !== d.swapSigner },
    ],
    navStatus,
  };
}
