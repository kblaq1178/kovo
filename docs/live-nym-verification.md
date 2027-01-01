# Live Nym verification

Status: **prepared, not run yet.** This page will hold the setup and the measured results of
Kovo's own three flows through live Nym. The steps below run only after approval.

## Setup

- **Machine:** Kehinde's Windows PC. Kovo runs in Windows PowerShell; the official
  `nym-socks5-client` 1.1.91 (release `nym-binaries-v2026.24-kyoto`) runs in WSL2 (Ubuntu) and
  listens on `127.0.0.1:1080`.
- **Network Requester:** chosen from Nym's Harbourmaster list (recently pinged, high routing score)
  by `scripts/start-nym-wsl.ps1`.
- **Destinations a remote Nym exit must reach:**
  - Flow 1 (paid data) and Flow 3 (trade submission): the demo seller and the dry-run BEP-322
    simulator, served by `npm run kovo -- serve-demo` on `127.0.0.1:8790` and exposed through a
    **temporary HTTPS tunnel**. That server serves only `/api/v1/alpha` and `/api/v1/bep322`;
    nothing else from the website is exposed.
  - Flow 2 (chain reads): BSC mainnet `https://bsc-dataseed.bnbchain.org` and testnet
    `https://bsc-testnet.bnbchain.org` (see "Change after the run" below).
  - IP echo: `https://api.ipify.org` (IPv4) and `https://api6.ipify.org` (IPv6), each measured
    for every flow in every sample, directly and through Nym.
- **Report settings:** `KOVO_TRANSPORT=nym`, `KOVO_REQUIRE_LIVE_NYM=1`, 5 runs per mode,
  `--redact-direct-ip`.
- **Which addresses count as Nym exits:** only addresses Kovo measured through Nym (IPv4 and IPv6,
  every flow, every sample). An exit can reach one service over IPv4 and another over IPv6 (the
  tunnel is reachable over IPv6, the IPv4 echo is not), so both are measured. Every address the
  seller and trade endpoint saw in Kovo mode is checked against these; any address that was not
  measured is rejected, and the report is not accepted.
- **Masking:** after the comparison, every one of the operator's own addresses (the direct
  baseline, every direct IPv4 and IPv6 measurement in every sample, and what the seller and trade
  endpoint saw in the Without-Kovo runs) is replaced in full with `operator-ip-masked` in both
  files. The measured Nym exits and "Different: yes" stay. Kovo checks the masked files in memory
  and writes them to `reports\live-nym\` only if no other address is left.
- **Preflight:** before the long run, every destination is checked once directly and once through
  Nym (mainnet and testnet chain IDs, seller 402, simulator, IPv4 echo; IPv6 echo optional). If
  anything fails through Nym, the run does not start.
- **DNS:** a failed name lookup in the direct comparison is retried at most twice per request, and
  every retry is recorded in the report. Kovo-mode requests are never retried directly.
- **Rejected reports:** a report that fails any check is not written to `reports\live-nym\`; a copy
  for inspection goes to `reports\tmp\rejected\`, which git ignores. The check summary always
  prints, with the operator's addresses masked; an unverified address is shown only by its network
  prefix and where it appears in the JSON.
- **Tunnel headers:** the tunnel adds `X-Forwarded-For` to every request. The demo services trust it
  only because they are explicitly started with `--trust-proxy`: they then take the caller's IP from
  it (so the seller records the Nym exit in the With-Kovo run) and do not count it as an identifying
  header the agent sent. Without that setting they ignore it for the caller IP and count it as a
  caller header. `live-nym-run.ps1` refuses to run unless the seller reports that it trusts the
  tunnel, and the report records it ("Forwarding headers trusted by the seller / by the trade
  endpoint").

## The tunnel

A Cloudflare quick tunnel (`cloudflared`), which needs no account and gives a random
`https://<name>.trycloudflare.com` address for as long as the command runs.

- It points at `127.0.0.1:8790` only, so only the demo seller and trade simulator are reachable.
- Anyone who learns the address can call those two endpoints while the tunnel is open. They only
  issue payment challenges, verify signatures, and decode dry-run transactions; no tokens move and
  nothing is broadcast.
- The tunnel is closed right after the run.

## Steps (for approval; nothing below has been run)

Four PowerShell windows, all in the Kovo folder.

**Window 1: the Nym client in WSL2.** Leave it open.

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-nym-wsl.ps1
```

**Window 2: the demo seller and trade simulator only,** configured to run behind the tunnel.
Leave it open.

```powershell
npm run kovo -- serve-demo --trust-proxy
```

**Window 3: the temporary tunnel** (install once with `winget install --id Cloudflare.cloudflared`).
Leave it open and copy the `https://….trycloudflare.com` address it prints.

```powershell
cloudflared tunnel --url http://127.0.0.1:8790
```

**Window 4: the live run.** It checks that the tunnel answers with HTTP 402, that live Nym is
proven, asks for a final "yes", then runs the proof.

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\live-nym-run.ps1 -TunnelUrl https://<name>.trycloudflare.com
```

**Afterwards:** Ctrl+C in window 3 (tunnel), then window 2, then window 1. Review the two new files
in `reports\live-nym\` (Markdown and JSON) before they are committed.

### With real BSC Testnet transactions (the settlement path)

Add `-LiveTx` to run the whole Milestone B flow over live Nym. Before the final "yes", the script
also checks that the seller offers on-chain settlement. It then runs the headline demo
(`demo --live-tx`) and the proof (`proof --live-tx`). Each session mines four transactions from the
testnet sponsor: the top-up, the ERC-5564 announce, `KovoX402Settlement.pay`, and the swap. That's
about 0.0021 tBNB per session: one for the demo, plus one per sample.

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\live-nym-run.ps1 -TunnelUrl https://<name>.trycloudflare.com -LiveTx -Samples 3
```

The report goes to `reports\live-nym-settlement\` (or `-OutDir`; `reports\live-nym\` is refused).
On top of the usual four parts, it times each on-chain transaction from broadcast to mined receipt
through Nym, and lists the seller's receipt check as a clearnet exception: the demo seller reads the
payment's receipt from BSC Testnet over its own connection. On-chain transactions have no without-Nym
baseline, because without Kovo nothing is broadcast.

## Known risks

- **Exit policy.** Nym exits only connect to destinations their exit policy allows. The default
  endpoints are all HTTPS on port 443. A different endpoint can be passed for one run with
  `-TestnetRpcUrl https://…`; record any such change here.
- **Provider quality.** If the Nym check does not pass within a few minutes, pick a new provider:
  `.\scripts\start-nym-wsl.ps1 -Reinit`.
- **Speed.** Each Kovo-mode request opens a new connection through the mixnet, so a full run with 5
  samples per mode can take several minutes.

## Change after the run: the default testnet endpoint

The previous default, `https://data-seed-prebsc-1-s1.bnbchain.org:8545`, failed DNS resolution
twice on Kehinde's direct (Without Kovo) connection, while it worked through Nym (where the exit
resolves names). The approved live run therefore used `-TestnetRpcUrl https://bsc-testnet.bnbchain.org`,
BNB Chain's testnet endpoint on port 443. That endpoint is now the default
(`BSC_TESTNET_RPC_URL`), so the default setup matches the recorded run, and every default
destination uses port 443, which Nym exits normally allow.

## Results

Recorded on 2026-12-28 (UTC) on Kehinde's Windows PC (Nym client in WSL2, seller and simulator
behind a temporary Cloudflare tunnel, `serve-demo --trust-proxy`), at commit `b4dba5a`, with 5 runs
per mode and live BSC chain data. Reviewed and approved by Kehinde, then committed unchanged:

- [`reports/live-nym/kovo-proof-live-nym-2026-12-28T07-27-37-731Z.md`](../reports/live-nym/kovo-proof-live-nym-2026-12-28T07-27-37-731Z.md)
- [`reports/live-nym/kovo-proof-live-nym-2026-12-28T07-27-37-731Z.json`](../reports/live-nym/kovo-proof-live-nym-2026-12-28T07-27-37-731Z.json)

**All 8 checks passed:** three flows completed With Kovo (5/5 runs) and Without Kovo (5/5 runs);
the spending wallet differs from the public identity in every run; payment details removed;
lost-connection test 3/3 refused, 0 direct fallbacks; 0 direct requests and 0 local DNS lookups in
Kovo mode; every address the services saw in Kovo mode was a measured Nym exit (10 of 10); IP
address hidden.

**Source IP.** Through Nym, the measured exit was `141.227.135.132` over IPv4 and
`2001:41d0:ab04::4:0:79` over IPv6. The seller and the trade endpoint (reached through the tunnel,
which accepts IPv6) saw the IPv6 exit in all 5 runs; both addresses were measured through Nym, so
both are verified. The operator's direct connection measured no IPv6 address; its IPv4 address is
masked as `operator-ip-masked` throughout both files. 141 Kovo-mode requests went through the proxy,
and the direct comparison needed 0 DNS retries.

**Payment details.** Without Kovo, the seller received the public identity as payer, the
`resource_url`, `description` and `reason`, and the headers `user-agent`, `accept-language` and
`x-agent-id`. With Kovo it received a fresh stealth spending wallet as payer, none of those fields,
and no identifying headers, in all 5 runs. Payments were signed, not settled; trades were a signed
dry run, never broadcast.

**Latency** (median of 5; min to max in brackets):

| Task | Without Kovo | Through Nym | Added by Nym |
| --- | --- | --- | --- |
| Buying market data | 1.4 s (1.3–2.7) | 4.8 s (4.3–6.3) | +3.3 s |
| Checking BNB Chain | 5.0 s (4.7–6.3) | 42.9 s (40.3–52.5) | +37.8 s |
| Preparing a trade | 3.5 s (2.3–6.9) | 22.7 s (22.0–23.6) | +19.2 s |

The chain-read and trade times come mostly from the number of requests made one after another, each
over a new connection through Nym. A proposal to reduce them without weakening privacy or the
fail-closed behaviour is pending review; it is not implemented.

**Note.** The report's clearnet-exceptions table names `api.ipify.org` for the direct baseline; the
direct comparison also queried `api6.ipify.org` for IPv6 (it found no direct IPv6 address). Like the
IPv4 echo, it carries no agent traffic. Reports generated after this run list both echo hosts in that
table; the saved report above is kept unchanged.

## Results with real settlement on BSC Testnet

Recorded on 2027-01-01 (UTC) on Kehinde's Windows PC, the same setup as above, at commit `1a59022`,
with `live-nym-run.ps1 -LiveTx -Samples 3 -TestnetRpcUrl https://bsc-testnet.bnbchain.org`. The
settlement contract is `KovoX402Settlement` at `0x28c7486AcbfA3a555f183A5E5a74Cc4D3F7EdaAA`.
Committed unchanged:

- [`reports/live-nym-settlement/kovo-proof-live-nym-2027-01-01T08-25-29-348Z.md`](../reports/live-nym-settlement/kovo-proof-live-nym-2027-01-01T08-25-29-348Z.md)
- [`reports/live-nym-settlement/kovo-proof-live-nym-2027-01-01T08-25-29-348Z.json`](../reports/live-nym-settlement/kovo-proof-live-nym-2027-01-01T08-25-29-348Z.json)

**All 10 checks passed.** That's the 8 above, plus "Trade broadcast and mined on BSC Testnet" and
"Payment settled on BSC Testnet", for all 3 runs. Each run used its own fresh stealth wallet, which
the sponsor funded (0.002 tBNB) and the ERC-5564 Announcer announced. That wallet then paid the
seller 0.0001 tBNB through `KovoX402Settlement.pay` and swapped 0.0005 tBNB on PancakeSwap V2. Each
`PaymentSettled` log matches its payer, recipient and amount. The seller checked the receipt before
serving, and the resource commitment is salted, so it can't be rebuilt from public data. All 8
transaction hashes in the report were checked on chain: each is a mined BSC Testnet transaction
(status 1).

**Routing.** All three flows went through the mixnet, with 130 Kovo-mode requests through the proxy,
0 local DNS lookups and 0 direct requests. The lost-connection test refused 3/3, with 0 direct
fallbacks. The clearnet exceptions are all outside the agent: the operator's direct IP baseline,
the Without-Kovo comparison, the Nym provider lookup at setup, and, new with settlement, the demo
seller's own receipt check against `bsc-testnet.bnbchain.org`. Through Nym, services saw the exits
`141.227.135.132` and `2001:41d0:ab04::4:0:79`; the seller saw the IPv6 exit in all 3 runs. The
operator's own addresses are masked throughout.

**Latency** (median over 3 runs, without / with Kovo): paid-data 2.0 s / 65.9 s, rpc 4.7 s /
45.0 s, swap 2.8 s / 24.8 s. With Kovo, paid-data includes the session's top-up, announce and
on-chain payment, and swap includes broadcasting and mining; without Kovo both are signed only. So
those two rows are not like for like. Each transaction through Nym, from broadcast to mined receipt
(median): top-up 6.6 s, announce 6.6 s, x402 payment 7.7 s, swap 6.8 s. Transactions have no
without-Nym baseline, because without Kovo nothing is broadcast.

The headline demo (`demo --live-tx`) ran over live Nym just before the proof, and mined its own four
transactions:
[top-up](https://testnet.bscscan.com/tx/0xe2001a36e384447c1f070e1cbe0201938dc569e377ff1ba7decb4a808a6e21b8),
[announce](https://testnet.bscscan.com/tx/0xabfa023cb9066f8fe2e08c5ffb570987f5aea7d946978ecb607ebc437b1cce27),
[payment](https://testnet.bscscan.com/tx/0xc405449443269449094e8cf5398e738e8ea79230059e8111c5701474d061ba4f)
(verified by the seller), and
[swap](https://testnet.bscscan.com/tx/0x29852f501415e4097e7191ed29c81271393526213cfa87906959a44df5672004).
