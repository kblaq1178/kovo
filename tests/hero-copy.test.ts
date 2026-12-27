import { describe, expect, it } from "vitest";
import { heroCopy } from "../src/app/components/hero-copy";
import type { DemoSnapshot, SideView } from "../src/server/site";

const ID = "0x3755c3B0219E0b38e27f7Ab439555226060958fa";
const W = "0x02edd1eec80AB8d34A72a7ba5144039D18c599dB";
const side = (o: Partial<SideView>): SideView => ({
  ok: { paidData: true, rpc: true, swap: true }, refused: false, error: null, wallet: ID,
  seller: { payer: ID, callerIp: "203.0.113.24", resourceUrl: "https://x/api/v1/alpha", description: "CAKE/WBNB 15m alpha snapshot for session strategy", reason: "pre-trade-signal", headers: ["user-agent", "x-agent-id"], authorizationFields: [] },
  swapSigner: ID, egressIp: "203.0.113.24", blockNumber: 1, ...o,
});
function snap(state: "harness" | "live-nym" | "unreachable", kovo: Partial<SideView> = {}): DemoSnapshot {
  return {
    ranAt: "", mockChainData: false, identity: ID, changes: [],
    transport: { state, label: state === "harness" ? "Local Mixnet Proxy Harness" : state === "live-nym" ? "Live Nym Mixnet" : "SOCKS5 unreachable: requests stopped", usable: state !== "unreachable", claimsNymExit: state === "live-nym", detail: "", directIp: null, exitIp: null },
    session: {} as DemoSnapshot["session"],
    direct: side({}),
    kovo: side({ wallet: W, swapSigner: W, seller: { payer: W, callerIp: "203.0.113.24", resourceUrl: null, description: null, reason: null, headers: [], authorizationFields: [] }, ...kovo }),
  };
}

describe("hero copy honesty rules", () => {
  it("the test connection never claims a Nym exit, and the IP row is not marked as changed", () => {
    const c = heroCopy(snap("harness"), "with", null);
    expect(c.conn.strong).toBe("Local test connection, not Nym.");
    expect(c.field).toEqual({ title: "Test connection", value: "Stands in for Nym. It does not hide your IP." });
    expect(c.saw[1]).toMatchObject({ value: "203.0.113.24, not hidden (test connection)", changed: false });
    expect(JSON.stringify(c)).not.toMatch(/Nym exit/);
    expect(c.saw[0]).toMatchObject({ value: "0x02ed…99dB, no payment details", changed: true });
    expect(c.saw[2].changed).toBe(true);
  });

  it("live Nym marks the IP as changed only when the exit IP really differs", () => {
    expect(heroCopy(snap("live-nym", { egressIp: "198.51.100.73" }), "with", null).saw[1]).toEqual({ label: "BSC RPC node saw", value: "198.51.100.73, a Nym exit", changed: true });
    expect(heroCopy(snap("live-nym"), "with", null).saw[1].changed).toBe(false);
  });

  it("a stopped transport says nothing was sent", () => {
    const c = heroCopy(snap("unreachable", { refused: true }), "with", null);
    expect(c.saw.every((s) => s.value === "Nothing sent: Kovo stopped")).toBe(true);
    expect(c.navStatus).toBe("Stopped");
  });

  it("Without Kovo shows the leaks and marks nothing", () => {
    const c = heroCopy(snap("harness"), "without", null);
    expect(c.saw[0].value).toBe("0x3755…58fa and “pre-trade-signal”");
    expect(c.saw.every((s) => !s.changed)).toBe(true);
    expect(c.wallet).toBeNull();
    expect(c.field).toBeNull();
  });

  it("Nym down uses the real lost-connection result", () => {
    const kill = { summary: "3/3 refused · 0 direct fallbacks" } as Parameters<typeof heroCopy>[2];
    const c = heroCopy(snap("harness"), "down", kill);
    expect(c.conn.rest).toContain("3/3 refused · 0 direct fallbacks");
    expect(c.list.every((r) => r.value === "Nothing sent")).toBe(true);
  });

  it("labels mock chain data", () => {
    expect(heroCopy({ ...snap("harness"), mockChainData: true }, "with", null).note).toMatch(/mock node/);
  });
});
