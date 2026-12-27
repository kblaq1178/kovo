export type FailClosedReason =
  | "proxy-unreachable" // nothing answers SOCKS5 at the configured address
  | "nym-not-verified" // a SOCKS5 proxy answers, but its exit IP was not proven to differ from ours
  | "live-nym-required" // KOVO_REQUIRE_LIVE_NYM=1 and the transport is not live Nym
  | "direct-egress-blocked" // code tried to send a Kovo-mode request without the proxy
  | "in-flight-failure"; // the proxy hop failed while the request was being sent

/**
 * Thrown whenever Kovo refuses to send a request. Kovo never retries such a
 * request directly or through a different proxy.
 */
export class KovoFailClosedError extends Error {
  override readonly name = "KovoFailClosedError";
  readonly failClosed = true as const;
  constructor(
    readonly reason: FailClosedReason,
    message: string,
    readonly details: { socks5Url?: string; destination?: string; cause?: string } = {},
  ) {
    super(message);
  }
}

/** Invalid configuration, such as a `socks5://` URL that would resolve DNS locally. */
export class KovoConfigError extends Error {
  override readonly name = "KovoConfigError";
}
