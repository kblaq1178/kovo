export * from "./errors.js";
export * from "./socks-url.js";
export * from "./probe.js";
export * from "./harness.js";
export * from "./transport.js";
export * from "./killswitch.js";

import type { KovoConfig } from "../config.js";
import { LocalMixnetHarness } from "./harness.js";
import { resolveTransport, type ResolvedTransport } from "./transport.js";

/** Resolves the transport from Kovo configuration (NYM_SOCKS5_URL, KOVO_TRANSPORT, KOVO_REQUIRE_LIVE_NYM). */
export function resolveTransportFromConfig(config: KovoConfig): Promise<ResolvedTransport> {
  return resolveTransport({
    selection: config.transport,
    socks5Url: config.nymSocks5Url,
    requireLiveNym: config.requireLiveNym,
    ipEchoUrl: config.ipEchoUrl,
    harness: config.transport === "harness" ? new LocalMixnetHarness({ latencyMs: config.harnessLatencyMs }) : undefined,
  });
}
