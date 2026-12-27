import { KovoConfigError } from "./errors.js";

export interface ParsedSocksUrl {
  url: string;
  host: string;
  port: number;
}

/**
 * Accepts only `socks5h://host:port`. `socks5h` makes the proxy resolve destination
 * hostnames, so no DNS query for a destination ever leaves this machine. Plain
 * `socks5://` resolves locally and is refused.
 */
export function parseSocks5hUrl(input: string): ParsedSocksUrl {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    throw new KovoConfigError(`Invalid SOCKS5 URL: ${input}`);
  }
  if (u.protocol === "socks5:" || u.protocol === "socks:" || u.protocol === "socks4:" || u.protocol === "socks4a:") {
    throw new KovoConfigError(
      `Refusing ${u.protocol}// because it resolves DNS on this machine. Use socks5h:// so DNS is resolved at the proxy.`,
    );
  }
  if (u.protocol !== "socks5h:") throw new KovoConfigError(`Unsupported proxy scheme ${u.protocol}// (use socks5h://)`);
  const port = Number(u.port || 1080);
  if (!u.hostname || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new KovoConfigError(`Invalid SOCKS5 host or port in ${input}`);
  }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  return { url: `socks5h://${u.host}`, host, port };
}
