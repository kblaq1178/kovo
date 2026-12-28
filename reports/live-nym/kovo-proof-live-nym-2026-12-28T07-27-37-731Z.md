# Kovo proof report

- **Transport:** Live Nym Mixnet
- **Generated:** 2026-12-28T07:27:37.731Z
- **Runs per mode:** 5
- **Chain data:** live (bsc-dataseed.bnbchain.org, bsc-testnet.bnbchain.org)

> Live Nym Mixnet: in all 5 runs every flow left through a Nym exit (141.227.135.132, 2001:41d0:ab04::4:0:79); every address the seller and trade endpoint saw was one of these measured exits; none matched the operator's own addresses (operator-ip-masked).

## Part 1. Outbound flows: mixnet or clearnet

| Flow | Task | Route (With Kovo) | Destinations | Direct echo IP | Kovo echo IP | Completed (without / with) |
| --- | --- | --- | --- | --- | --- | --- |
| paid-data | Buying market data (x402/B402) | mixnet (Live Nym Mixnet) | protocol-news-divided-plants.trycloudflare.com | operator-ip-masked | 141.227.135.132 | yes / yes |
| rpc | Checking BNB Chain (JSON-RPC) | mixnet (Live Nym Mixnet) | bsc-dataseed.bnbchain.org, bsc-testnet.bnbchain.org | operator-ip-masked | 141.227.135.132 | yes / yes |
| swap | Preparing a trade (PancakeSwap V2 + BEP-322) | mixnet (Live Nym Mixnet) | bsc-dataseed.bnbchain.org, protocol-news-divided-plants.trycloudflare.com | operator-ip-masked | 141.227.135.132 | yes / yes |

### Clearnet exceptions

| Exception | Destination | Reason |
| --- | --- | --- |
| Direct IP baseline | api.ipify.org | Measures the operator's real IP for the comparison in Part 2. Carries no agent traffic. |
| Browser to the Kovo website's own API | the website's own origin | The page talks to its own server, which then runs the flows. Not agent traffic. |
| Without-Kovo comparison runs | protocol-news-divided-plants.trycloudflare.com, bsc-dataseed.bnbchain.org, bsc-testnet.bnbchain.org, api.ipify.org | Deliberately sent directly to show what leaks without Kovo. |
| Nym provider lookup (setup only) | mainnet-node-status-api.nymtech.cc | The start-nym scripts query Harbourmaster before the Nym client starts. Not agent traffic; not made by Kovo while running. |

### Coverage

| Item | Value |
| --- | --- |
| Transport | Live Nym Mixnet |
| SOCKS5 with remote DNS (socks5h://) | yes |
| DNS resolved at the proxy | yes |
| Kovo-mode requests through the proxy | 141 |
| Local DNS queries for destinations | 0 |
| Direct requests attempted in Kovo mode | 0 |
| DNS retries in the direct comparison (at most 2 per request; never in Kovo mode) | 0 |
| Headers removed in Kovo mode | user-agent, x-forwarded-for, accept-language, cookie, x-kovo-agent-id, x-agent-id, x-resource-url, x-description, x-reason, resource-url, description, reason, x-kovo-resource-url, x-kovo-description, x-kovo-reason |

**DNS check:** Kovo made 0 local DNS lookups for destinations; hostnames were sent to the proxy (socks5h).

## Part 2. Source IP with and without the mixnet

| Direct IP | Exit IP through Kovo | Different | Transport |
| --- | --- | --- | --- |
| operator-ip-masked | 141.227.135.132, 2001:41d0:ab04::4:0:79 | yes | Live Nym Mixnet |

| Measured across all runs | IPv4 | IPv6 |
| --- | --- | --- |
| Directly (the operator) | operator-ip-masked | none |
| Through Kovo (exits) | 141.227.135.132 | 2001:41d0:ab04::4:0:79 |

Addresses the seller and trade endpoint saw in Kovo mode, checked against the exits measured through Kovo:

| Address | Seen by | Runs | Measured Nym exit |
| --- | --- | --- | --- |
| 2001:41d0:ab04::4:0:79 | seller, trade endpoint | 1, 2, 3, 4, 5 | yes |

**IP isolation: proven for this run.** Live Nym Mixnet: in all 5 runs every flow left through a Nym exit (141.227.135.132, 2001:41d0:ab04::4:0:79); every address the seller and trade endpoint saw was one of these measured exits; none matched the operator's own addresses (operator-ip-masked).

### Paid data (x402/B402): what the seller received

| Detail | Without Kovo | With Kovo |
| --- | --- | --- |
| HTTP 402 challenge | yes | yes |
| Scheme | eip712 | eip712 |
| Receipt verified | yes | yes |
| Payer the seller saw | 0x98499df4b17de3d6631B150aC4a44989cB730902 | 0x4E79e5E76b2E5ca890451239B822553DeE1efe5C |
| Caller IP the seller saw | operator-ip-masked | 2001:41d0:ab04::4:0:79 |
| resource_url | https://protocol-news-divided-plants.trycloudflare.com/api/v1/alpha | not sent |
| description | CAKE/WBNB 15m alpha snapshot for session strategy | not sent |
| reason | pre-trade-signal | not sent |
| Settlement | Payments are signed but not settled. | Payments are signed but not settled. |
| Forwarding headers trusted by the seller | yes (configured: runs behind a tunnel or host) | yes (configured: runs behind a tunnel or host) |

### Chain reads (BSC JSON-RPC)

| Detail | Without Kovo | With Kovo |
| --- | --- | --- |
| Account read | 0x98499df4b17de3d6631B150aC4a44989cB730902 (identity) | 0x4E79e5E76b2E5ca890451239B822553DeE1efe5C (spending) |
| Mainnet chain ID / block | 56 / 141942442 | 56 / 141942595 |
| Testnet chain ID / block | 97 / 151068291 | 97 / 151068488 |
| ERC-8004 registry has code (mainnet) | yes | yes |
| PancakeSwap quote, 0.001 BNB to CAKE (wei) | 304503845148432681 | 304504093536249652 |

### Trade (PancakeSwap V2, BEP-322 submission)

| Detail | Without Kovo | With Kovo |
| --- | --- | --- |
| Wallet that signed | 0x98499df4b17de3d6631B150aC4a44989cB730902 | 0x4E79e5E76b2E5ca890451239B822553DeE1efe5C |
| Simulation succeeded | yes | yes |
| Balance override used in simulation | yes | yes |
| Gas limit from | eth_estimateGas | eth_estimateGas |
| Submission accepted (dry run) | yes | yes |
| Broadcast | no: signed dry run, not broadcast | no: signed dry run, not broadcast |
| Forwarding headers trusted by the trade endpoint | yes (configured: runs behind a tunnel or host) | yes (configured: runs behind a tunnel or host) |

## Part 3. Routing bypass prevention

Lost-connection test: Kovo was pointed at the closed endpoint `socks5h://127.0.0.1:1` (reachable: no) and the three full flows were run.

| Flow | Refused | Error | Direct fallback |
| --- | --- | --- | --- |
| paid-data | yes | KovoFailClosedError | no |
| rpc | yes | KovoFailClosedError | no |
| swap | yes | KovoFailClosedError | no |

**Result: 3/3 refused · 0 direct fallbacks** (pass)

| Check | Result | Detail |
| --- | --- | --- |
| No local DNS lookups in Kovo mode | pass | Kovo made 0 local DNS lookups for destinations; hostnames were sent to the proxy (socks5h). |
| Seller received no resource_url, description, or reason | pass | all 5 runs: resource_url: not sent; description: not sent; reason: not sent |
| Seller received no identifying headers | pass | all 5 runs: none |
| Payment authorization carried only scheme, payer, signature, nonce, expiry, mac | pass | all 5 runs: scheme, payer, signature, nonce, expiry, mac |
| Trade submission endpoint received no identifying headers | pass | all 5 runs: none |
| No direct (unproxied) requests in Kovo mode | pass | 0 direct attempts blocked; 0 unexpected clearnet requests |

## Part 4. Latency for three flows

Transport: Live Nym Mixnet. Each cell is min / median (p50) / p95 / max over completed runs. Flows without samples are marked **unmeasured**.

| Flow | Without Kovo | With Kovo | Median overhead |
| --- | --- | --- | --- |
| paid-data | 1262 / 1444 / 2672 / 2672 ms (n=5) | 4283 / 4758 / 6325 / 6325 ms (n=5) | +3314 ms |
| rpc | 4730 / 5030 / 6264 / 6264 ms (n=5) | 40282 / 42860 / 52480 / 52480 ms (n=5) | +37830 ms |
| swap | 2266 / 3463 / 6886 / 6886 ms (n=5) | 21957 / 22668 / 23608 / 23608 ms (n=5) | +19205 ms |

## Summary of checks

| Check | Result | Detail |
| --- | --- | --- |
| Three flows completed With Kovo | pass | 5/5 runs completed all three flows |
| Three flows completed Without Kovo | pass | 5/5 runs completed all three flows |
| Spending wallet differs from the public identity | pass | identity 0x98499df4b17de3d6631B150aC4a44989cB730902; all 5 runs paid and signed by their own new wallet (first: 0x4E79e5E76b2E5ca890451239B822553DeE1efe5C) |
| Payment details removed | pass | see Part 3 |
| Lost-connection test | pass | 3/3 refused · 0 direct fallbacks |
| No direct requests or local DNS lookups in Kovo mode | pass | 0 direct attempts blocked; 0 unexpected clearnet requests; 0 local DNS lookups |
| Every address the services saw in Kovo mode is a measured Nym exit | pass | 10 addresses seen; 10 verified; 0 not verified; 0 matched the operator's own addresses |
| IP address hidden (Live Nym only) | pass | exits 141.227.135.132, 2001:41d0:ab04::4:0:79 vs direct operator-ip-masked |

## Appendix: identity and funding

| Detail | Without Kovo | With Kovo |
| --- | --- | --- |
| ERC-8004 identity | 0x98499df4b17de3d6631B150aC4a44989cB730902 | 0x98499df4b17de3d6631B150aC4a44989cB730902 |
| x402 payer | 0x98499df4b17de3d6631B150aC4a44989cB730902 | 0x4E79e5E76b2E5ca890451239B822553DeE1efe5C |
| BSC swapper (trade signer) | 0x98499df4b17de3d6631B150aC4a44989cB730902 | 0x4E79e5E76b2E5ca890451239B822553DeE1efe5C |
| Identity equals payer | yes | no |
| Identity equals swapper | yes | no |
| Identifying headers the seller received | user-agent, accept-language, x-agent-id | none |
| Spending wallet source | the public identity wallet | fresh ERC-5564 stealth address (view tag 126, key recovery verified: yes) |
| Funding source | not funded (dry run) | not funded (dry run) |
| Funding unlinkability | n/a: the identity pays directly | not shown; funding the spending wallet straight from the identity would link them |

### What changed

| Detail | Without Kovo | With Kovo | Changed |
| --- | --- | --- | --- |
| Route | Direct (no proxy) | Live Nym Mixnet | yes |
| Wallet used to pay | 0x98499df4b17de3d6631B150aC4a44989cB730902 | 0x4E79e5E76b2E5ca890451239B822553DeE1efe5C | yes |
| Wallet used to sign the trade | 0x98499df4b17de3d6631B150aC4a44989cB730902 | 0x4E79e5E76b2E5ca890451239B822553DeE1efe5C | yes |
| Public identity pays and signs | yes | no | yes |
| IP address the seller saw | operator-ip-masked | 2001:41d0:ab04::4:0:79 | yes |
| resource_url the seller received | https://protocol-news-divided-plants.trycloudflare.com/api/v1/alpha | not sent | yes |
| description the seller received | CAKE/WBNB 15m alpha snapshot for session strategy | not sent | yes |
| reason the seller received | pre-trade-signal | not sent | yes |
| Identifying headers the seller received | accept-language, user-agent, x-agent-id | none | yes |
| Payment authorization fields | scheme, payer, signature, nonce, expiry, mac, resource, resource_url, description, reason, challenge | scheme, payer, signature, nonce, expiry, mac | yes |
| Egress IP (paid-data) | operator-ip-masked | 141.227.135.132 | yes |
| Egress IPv6 (paid-data) | none | 2001:41d0:ab04::4:0:79 | yes |
| Egress IP (rpc) | operator-ip-masked | 141.227.135.132 | yes |
| Egress IPv6 (rpc) | none | 2001:41d0:ab04::4:0:79 | yes |
| Egress IP (swap) | operator-ip-masked | 141.227.135.132 | yes |
| Egress IPv6 (swap) | none | 2001:41d0:ab04::4:0:79 | yes |

## Limits

- Transactions on BNB Chain remain public, including trade amounts.
- Sending funds straight from the public identity wallet to the spending wallet can link the two.
- Nym adds latency (seconds), so Kovo is not for high-frequency trading.
- Kovo cannot protect against a compromised operator machine.
- Payments are signed but not settled: no tokens move.
- Trades are a signed dry run, not broadcast.
- Privacy Pools funding, when shown, is simulated.
- The ERC-8004 identity is not registered on-chain in this demo; registration is optional and needs gas.
- Even with the IP hidden, an RPC provider can try to link requests by timing; Kovo keeps identity reads out of spending runs to reduce this.
