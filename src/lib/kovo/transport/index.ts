export * from "./errors";
export * from "./socks-url";
export * from "./probe";
export * from "./harness";
export * from "./transport";
export * from "./killswitch";

import type { KovoConfig } from "../config";
import { LocalMixnetHarness } from "./harness";
import { resolveTransport, type ResolvedTransport } from "./transport";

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
