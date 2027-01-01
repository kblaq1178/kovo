# Kovo proof report

- **Transport:** Live Nym Mixnet
- **Generated:** 2027-01-01T08:25:29.348Z
- **Runs per mode:** 3
- **Chain data:** live (bsc-dataseed.bnbchain.org, bsc-testnet.bnbchain.org)

> Live Nym Mixnet: in all 3 runs every flow left through a Nym exit (141.227.135.132, 2001:41d0:ab04::4:0:79); every address the seller and trade endpoint saw was one of these measured exits; none matched the operator's own addresses (operator-ip-masked, operator-ip-masked).

## Part 1. Outbound flows: mixnet or clearnet

| Flow | Task | Route (With Kovo) | Destinations | Direct echo IP | Kovo echo IP | Completed (without / with) |
| --- | --- | --- | --- | --- | --- | --- |
| paid-data | Buying market data (x402/B402) | mixnet (Live Nym Mixnet) | runner-tagged-skilled-amended.trycloudflare.com, bsc-testnet.bnbchain.org | operator-ip-masked | 141.227.135.132 | yes / yes |
| rpc | Checking BNB Chain (JSON-RPC) | mixnet (Live Nym Mixnet) | bsc-dataseed.bnbchain.org, bsc-testnet.bnbchain.org | operator-ip-masked | 141.227.135.132 | yes / yes |
| swap | Preparing a trade (PancakeSwap V2 + BEP-322) | mixnet (Live Nym Mixnet) | bsc-testnet.bnbchain.org | operator-ip-masked | 141.227.135.132 | yes / yes |

### Clearnet exceptions

| Exception | Destination | Reason |
| --- | --- | --- |
| Direct IP baseline | api.ipify.org, api6.ipify.org | Measures the operator's real IP (IPv4 and IPv6) for the comparison in Part 2. Carries no agent traffic. |
| Browser to the Kovo website's own API | the website's own origin | The page talks to its own server, which then runs the flows. Not agent traffic. |
| Seller's on-chain receipt check | bsc-testnet.bnbchain.org | The demo seller reads each payment's receipt from BSC Testnet over its own connection, to verify the settlement before serving. It is the seller's connection, not the agent's, and sends only the public transaction hash. |
| Without-Kovo comparison runs | runner-tagged-skilled-amended.trycloudflare.com, bsc-dataseed.bnbchain.org, bsc-testnet.bnbchain.org, api.ipify.org, api6.ipify.org | Deliberately sent directly to show what leaks without Kovo. |
| Nym provider lookup (setup only) | mainnet-node-status-api.nymtech.cc | The start-nym scripts query Harbourmaster before the Nym client starts. Not agent traffic; not made by Kovo while running. |

### Coverage

| Item | Value |
| --- | --- |
| Transport | Live Nym Mixnet |
| SOCKS5 with remote DNS (socks5h://) | yes |
| DNS resolved at the proxy | yes |
| Kovo-mode requests through the proxy | 130 |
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
| Directly (the operator) | operator-ip-masked | operator-ip-masked |
| Through Kovo (exits) | 141.227.135.132 | 2001:41d0:ab04::4:0:79 |

Addresses the seller and trade endpoint saw in Kovo mode, checked against the exits measured through Kovo:

| Address | Seen by | Runs | Measured Nym exit |
| --- | --- | --- | --- |
| 2001:41d0:ab04::4:0:79 | seller | 1, 2, 3 | yes |

**IP isolation: proven for this run.** Live Nym Mixnet: in all 3 runs every flow left through a Nym exit (141.227.135.132, 2001:41d0:ab04::4:0:79); every address the seller and trade endpoint saw was one of these measured exits; none matched the operator's own addresses (operator-ip-masked, operator-ip-masked).

### Paid data (x402/B402): what the seller received

| Detail | Without Kovo | With Kovo |
| --- | --- | --- |
| HTTP 402 challenge | yes | yes |
| Scheme | eip712 | eip712 |
| Receipt verified | yes | yes |
| Payer the seller saw | 0x422Ad2F658Ac6C2e991d4e40311c5cF6bbAc209F | 0xAbfd3882ceb3ba7b5B45F1df3A506B7315D64e43 |
| Caller IP the seller saw | operator-ip-masked | 2001:41d0:ab04::4:0:79 |
| resource_url | https://runner-tagged-skilled-amended.trycloudflare.com/api/v1/alpha | not sent |
| description | CAKE/WBNB 15m alpha snapshot for session strategy | not sent |
| reason | pre-trade-signal | not sent |
| Settlement | Payments are signed but not settled. | Settled on BSC Testnet and mined: https://testnet.bscscan.com/tx/0x257ba4b723ff451422980982d75470de3b42b9a2c84f537ffef0b36947fc26ed |
| Forwarding headers trusted by the seller | yes (configured: runs behind a tunnel or host) | yes (configured: runs behind a tunnel or host) |

### Chain reads (BSC JSON-RPC)

| Detail | Without Kovo | With Kovo |
| --- | --- | --- |
| Account read | 0x422Ad2F658Ac6C2e991d4e40311c5cF6bbAc209F (identity) | 0xAbfd3882ceb3ba7b5B45F1df3A506B7315D64e43 (spending) |
| Mainnet chain ID / block | 56 / 142718035 | 56 / 142718240 |
| Testnet chain ID / block | 97 / 151843109 | 97 / 151843351 |
| ERC-8004 registry has code (mainnet) | yes | yes |
| PancakeSwap quote, 0.001 BNB to CAKE (wei) | 311191870654937011 | 311191870654937011 |

### Trade (PancakeSwap V2, BEP-322 submission)

| Detail | Without Kovo | With Kovo |
| --- | --- | --- |
| Wallet that signed | 0x422Ad2F658Ac6C2e991d4e40311c5cF6bbAc209F | 0xAbfd3882ceb3ba7b5B45F1df3A506B7315D64e43 |
| Simulation succeeded | yes | yes |
| Balance override used in simulation | yes | no |
| Gas limit from | eth_estimateGas | eth_estimateGas |
| Submission accepted (dry run) | yes | no |
| Broadcast | no: signed dry run, not broadcast | yes: BSC Testnet (chain 97), mined: https://testnet.bscscan.com/tx/0x8c5b25ac7d7e0b9746fae2b193fcb505c2ee580e6309323227565de37e2a70a2 |
| Testnet sponsor top-up (temporary until Privacy Pools) | n/a | https://testnet.bscscan.com/tx/0x6ef1e81fc1a91aaa1c93729aee4b458cebe2abbdfddc5f9b1ad01683b9d1c22a (block 151843169, gas 21000) |
| ERC-5564 announce | n/a | https://testnet.bscscan.com/tx/0x3b6136ce46a36aa3d797f65a0d53da13f7bc83ee0051bb3ae85a7ac53e2a90df (block 151843208, gas 28313) |
| PancakeSwap V2 swapExactETHForTokens | n/a | https://testnet.bscscan.com/tx/0x8c5b25ac7d7e0b9746fae2b193fcb505c2ee580e6309323227565de37e2a70a2 (block 151843459, gas 120711) |
| Forwarding headers trusted by the trade endpoint | yes (configured: runs behind a tunnel or host) | not reported |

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
| Seller received no resource_url, description, or reason | pass | all 3 runs: resource_url: not sent; description: not sent; reason: not sent |
| Seller received no identifying headers | pass | all 3 runs: none |
| Payment authorization carried only scheme, payer, signature, nonce, expiry, mac (and txHash when settled on chain) | pass | all 3 runs: scheme, payer, signature, nonce, expiry, mac, txHash |
| Trade submission endpoint received no identifying headers | not claimed | not reported by this endpoint |
| No direct (unproxied) requests in Kovo mode | pass | 0 direct attempts blocked; 0 unexpected clearnet requests |

## Part 4. Latency for three flows

Transport: Live Nym Mixnet. Each cell is min / median (p50) / p95 / max over completed runs. Flows without samples are marked **unmeasured**.

| Flow | Without Kovo | With Kovo | Median overhead |
| --- | --- | --- | --- |
| paid-data | 1527 / 2045 / 5535 / 5535 ms (n=3) | 60500 / 65865 / 73473 / 73473 ms (n=3) | +63820 ms |
| rpc | 4121 / 4720 / 6197 / 6197 ms (n=3) | 41559 / 44987 / 46805 / 46805 ms (n=3) | +40267 ms |
| swap | 2610 / 2815 / 3011 / 3011 ms (n=3) | 23150 / 24848 / 25909 / 25909 ms (n=3) | +22033 ms |

On-chain transactions on BSC Testnet, from broadcast to mined receipt, through Live Nym Mixnet (With Kovo only):

| Transaction | Without Kovo | With Kovo |
| --- | --- | --- |
| Testnet sponsor top-up (temporary until Privacy Pools) | not sent (no on-chain baseline) | 6597 / 6620 / 6804 / 6804 ms (n=3) |
| ERC-5564 announce | not sent (no on-chain baseline) | 6351 / 6629 / 9955 / 9955 ms (n=3) |
| x402 payment (KovoX402Settlement.pay) | not sent (no on-chain baseline) | 6657 / 7677 / 8935 / 8935 ms (n=3) |
| PancakeSwap V2 swapExactETHForTokens | not sent (no on-chain baseline) | 6556 / 6827 / 7017 / 7017 ms (n=3) |

- With Kovo, paid-data includes the session's one sponsor top-up, the ERC-5564 announce and the on-chain settlement; without Kovo it is a signed authorization only. The two paid-data times are not like for like.
- With Kovo, the trade is broadcast and mined; without Kovo it is a signed dry run. The two trade times are not like for like.
- On-chain transactions have no without-Nym baseline: without Kovo nothing is broadcast or settled, so the public identity never spends.

## Summary of checks

| Check | Result | Detail |
| --- | --- | --- |
| Three flows completed With Kovo | pass | 3/3 runs completed all three flows |
| Three flows completed Without Kovo | pass | 3/3 runs completed all three flows |
| Spending wallet differs from the public identity | pass | identity 0x422Ad2F658Ac6C2e991d4e40311c5cF6bbAc209F; all 3 runs paid and signed by their own new wallet (first: 0xAbfd3882ceb3ba7b5B45F1df3A506B7315D64e43) |
| Payment details removed | pass | see Part 3 |
| Lost-connection test | pass | 3/3 refused · 0 direct fallbacks |
| No direct requests or local DNS lookups in Kovo mode | pass | 0 direct attempts blocked; 0 unexpected clearnet requests; 0 local DNS lookups |
| Every address the services saw in Kovo mode is a measured Nym exit | pass | 3 addresses seen; 3 verified; 0 not verified; 0 matched the operator's own addresses |
| Trade broadcast and mined on BSC Testnet (live runs only) | pass | run 1: https://testnet.bscscan.com/tx/0x8c5b25ac7d7e0b9746fae2b193fcb505c2ee580e6309323227565de37e2a70a2; run 2: https://testnet.bscscan.com/tx/0x9912d350ce14b4396d21a433f57ec72f1e9c26fc2a33b8a111df7eb7ecd18bb8; run 3: https://testnet.bscscan.com/tx/0xa33ad07aab0924e508d75512016342fbc2f0d976f5986f5c944981f582075c97 |
| Payment settled on BSC Testnet (live runs only) | pass | run 1: https://testnet.bscscan.com/tx/0x257ba4b723ff451422980982d75470de3b42b9a2c84f537ffef0b36947fc26ed; run 2: https://testnet.bscscan.com/tx/0x3af3e42aaa1b0632e9275a7bc67dff0ebf7029ad3547165131a8522b8e12180c; run 3: https://testnet.bscscan.com/tx/0x0d439fc5b5904310e02a38d2de0c5b4c18bac7e85bb81f6769d447ba019f7f71 |
| IP address hidden (Live Nym only) | pass | exits 141.227.135.132, 2001:41d0:ab04::4:0:79 vs direct operator-ip-masked, operator-ip-masked |

## Appendix: identity and funding

| Detail | Without Kovo | With Kovo |
| --- | --- | --- |
| ERC-8004 identity | 0x422Ad2F658Ac6C2e991d4e40311c5cF6bbAc209F | 0x422Ad2F658Ac6C2e991d4e40311c5cF6bbAc209F |
| x402 payer | 0x422Ad2F658Ac6C2e991d4e40311c5cF6bbAc209F | 0xAbfd3882ceb3ba7b5B45F1df3A506B7315D64e43 |
| BSC swapper (trade signer) | 0x422Ad2F658Ac6C2e991d4e40311c5cF6bbAc209F | 0xAbfd3882ceb3ba7b5B45F1df3A506B7315D64e43 |
| Identity equals payer | yes | no |
| Identity equals swapper | yes | no |
| Identifying headers the seller received | user-agent, accept-language, x-agent-id | none |
| Spending wallet source | the public identity wallet | fresh ERC-5564 stealth address (view tag 63, key recovery verified: yes) |
| Funding source | not funded (dry run) | Testnet sponsor top-up (temporary until Privacy Pools): https://testnet.bscscan.com/tx/0x6ef1e81fc1a91aaa1c93729aee4b458cebe2abbdfddc5f9b1ad01683b9d1c22a |
| Funding unlinkability | n/a: the identity pays directly | not shown: the sponsor 0x6B01c8d2f280B8A99b9B88a11A94241685647a27 funded the spending wallet in a public transaction, which links them on chain until Privacy Pools replaces the sponsor |

### What changed

| Detail | Without Kovo | With Kovo | Changed |
| --- | --- | --- | --- |
| Route | Direct (no proxy) | Live Nym Mixnet | yes |
| Wallet used to pay | 0x422Ad2F658Ac6C2e991d4e40311c5cF6bbAc209F | 0xAbfd3882ceb3ba7b5B45F1df3A506B7315D64e43 | yes |
| Wallet used to sign the trade | 0x422Ad2F658Ac6C2e991d4e40311c5cF6bbAc209F | 0xAbfd3882ceb3ba7b5B45F1df3A506B7315D64e43 | yes |
| Payment | signed but not settled | settled on BSC Testnet: 0x257ba4b723ff451422980982d75470de3b42b9a2c84f537ffef0b36947fc26ed | yes |
| Trade | signed dry run, not broadcast | broadcast on BSC Testnet: 0x8c5b25ac7d7e0b9746fae2b193fcb505c2ee580e6309323227565de37e2a70a2 | yes |
| Public identity pays and signs | yes | no | yes |
| IP address the seller saw | operator-ip-masked | 2001:41d0:ab04::4:0:79 | yes |
| resource_url the seller received | https://runner-tagged-skilled-amended.trycloudflare.com/api/v1/alpha | not sent | yes |
| description the seller received | CAKE/WBNB 15m alpha snapshot for session strategy | not sent | yes |
| reason the seller received | pre-trade-signal | not sent | yes |
| Identifying headers the seller received | accept-language, user-agent, x-agent-id | none | yes |
| Payment authorization fields | scheme, payer, signature, nonce, expiry, mac, resource, resource_url, description, reason, challenge | scheme, payer, signature, nonce, expiry, mac, txHash | yes |
| Egress IP (paid-data) | operator-ip-masked | 141.227.135.132 | yes |
| Egress IPv6 (paid-data) | operator-ip-masked | 2001:41d0:ab04::4:0:79 | yes |
| Egress IP (rpc) | operator-ip-masked | 141.227.135.132 | yes |
| Egress IPv6 (rpc) | operator-ip-masked | 2001:41d0:ab04::4:0:79 | yes |
| Egress IP (swap) | operator-ip-masked | 141.227.135.132 | yes |
| Egress IPv6 (swap) | operator-ip-masked | 2001:41d0:ab04::4:0:79 | yes |

## Limits

- Transactions on BNB Chain remain public, including trade amounts.
- Sending funds straight from the public identity wallet to the spending wallet can link the two.
- Nym adds latency (seconds), so Kovo is not for high-frequency trading.
- Kovo cannot protect against a compromised operator machine.
- With Kovo, the x402 payment was settled on BSC Testnet (0.0001 tBNB, test funds) through KovoX402Settlement and checked by the seller on chain. The Without-Kovo payment stays signed but not settled.
- With Kovo, trades were broadcast on BSC Testnet (test funds only). The Without-Kovo trade stays a signed dry run, so the identity spends nothing.
- A testnet sponsor funds each spending wallet in a public transaction, which links the sponsor and the spending wallet on chain. Privacy Pools replaces the sponsor.
- Privacy Pools funding, when shown, is simulated.
- The ERC-8004 identity is registered only with `kovo register-identity` on BSC Testnet, separately from spending runs; this report does not read the registration.
- Even with the IP hidden, an RPC provider can try to link requests by timing; Kovo keeps identity reads out of spending runs to reduce this.
