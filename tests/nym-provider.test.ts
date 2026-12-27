import { describe, expect, it } from "vitest";
import { currentProviders, type HarbourmasterService } from "../scripts/nym-provider.js";

const now = Date.parse("2026-12-27T19:00:00Z");
const addr = (s: string) => `${s}1111111111.${s}2222222222@${s}3333333333`;
const svc = (o: Partial<HarbourmasterService>): HarbourmasterService => ({
  service_provider_client_id: addr("A"),
  routing_score: 1,
  last_successful_ping_utc: "2026-12-27T18:50:00Z",
  ...o,
});

describe("Harbourmaster provider selection", () => {
  it("keeps only recently pinged, high-scoring providers with valid addresses, best first", () => {
    const out = currentProviders(
      [
        svc({ service_provider_client_id: addr("B"), last_successful_ping_utc: "2026-12-27T18:20:00Z" }),
        svc({ service_provider_client_id: addr("C"), last_successful_ping_utc: "2025-09-25T09:53:30Z" }), // stale
        svc({ service_provider_client_id: addr("D"), routing_score: 0.4 }), // low score
        svc({ service_provider_client_id: "not-an-address" }),
        svc({ service_provider_client_id: addr("E"), last_successful_ping_utc: "garbage" }),
        svc({ service_provider_client_id: addr("A") }),
      ],
      now,
    );
    expect(out.map((p) => p.address)).toEqual([addr("A"), addr("B")]);
    expect(out[0]!.pingAgeMinutes).toBe(10);
  });

  it("returns nothing when every provider is stale", () => {
    expect(currentProviders([svc({ last_successful_ping_utc: "2026-12-27T10:00:00Z" })], now)).toEqual([]);
  });
});
