import { describe, expect, it } from "vitest";
import { IDENTIFYING_HEADERS, METADATA_HEADERS, outboundHeaders, scrubHeaders } from "../src/lib/kovo/scrub.js";

describe("metadata scrubbing", () => {
  const all = [...IDENTIFYING_HEADERS, ...METADATA_HEADERS];

  it("covers every header the spec lists", () => {
    for (const h of [
      "user-agent", "x-forwarded-for", "accept-language", "cookie", "x-kovo-agent-id", "x-agent-id",
      "x-resource-url", "x-description", "x-reason", "resource-url", "description", "reason",
      "x-kovo-resource-url", "x-kovo-description", "x-kovo-reason",
    ]) expect(all).toContain(h);
  });

  it("removes every listed header in any letter case, and keeps the rest", () => {
    const input: Record<string, string> = { "Content-Type": "application/json", "X-Payment": "abc" };
    for (const h of all) input[h.toUpperCase()] = "v";
    const { headers, removed } = scrubHeaders(input);
    expect(Object.keys(headers).sort()).toEqual(["Content-Type", "X-Payment"]);
    expect(removed.sort()).toEqual([...all].sort());
  });

  it("Direct mode sends identifying headers and payment metadata; Kovo mode sends none", () => {
    const ctx = { identityAddress: "0xabc", purpose: { resourceUrl: "https://s/a", description: "d", reason: "r" } };
    const direct = outboundHeaders("direct", ctx).headers;
    expect(direct).toMatchObject({ "x-agent-id": "0xabc", "x-resource-url": "https://s/a", "x-description": "d", "x-reason": "r" });
    expect(direct["user-agent"]).toBeTruthy();
    const kovo = outboundHeaders("kovo", ctx, { "x-agent-id": "added-by-agent-code", accept: "application/json" });
    expect(kovo.headers).toEqual({ accept: "application/json" });
  });
});
