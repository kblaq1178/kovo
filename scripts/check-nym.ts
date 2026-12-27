/**
 * Checks, from this machine, that the Nym SOCKS5 proxy is reachable and is live Nym.
 *   npx tsx scripts/check-nym.ts
 * Uses NYM_SOCKS5_URL (default socks5h://127.0.0.1:1080) and IP_ECHO_URL.
 * Exit 0 = Live Nym Mixnet, 1 = not usable (Kovo would stop every request).
 */
import { loadConfig } from "../src/lib/kovo/config.js";
import { parseSocks5hUrl, probeSocks5, resolveTransport } from "../src/lib/kovo/transport/index.js";

const config = loadConfig();
const { host, port } = parseSocks5hUrl(config.nymSocks5Url);
const probe = await probeSocks5(host, port);
console.log(`SOCKS5 at ${host}:${port}: ${probe.reachable ? "answering" : `not answering (${probe.error})`}`);
if (probe.reachable) console.log("Measuring your direct IP and the exit IP through the proxy (can take ~30 s over Nym)...");
const { status } = await resolveTransport({
  selection: "nym",
  socks5Url: config.nymSocks5Url,
  requireLiveNym: true,
  ipEchoUrl: config.ipEchoUrl,
});
console.log(`Direct IP: ${status.directIp ?? "unmeasured"}`);
console.log(`Exit IP:   ${status.exitIp ?? "unmeasured"}`);
console.log(`Result:    ${status.label}`);
console.log(status.detail);
process.exit(status.state === "live-nym" ? 0 : 1);
