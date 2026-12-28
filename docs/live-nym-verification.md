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

Pending: the approved report files (`kovo-proof-live-nym-2026-12-28T07-27-37-731Z.md` and `.json`)
will be committed unchanged to `reports/live-nym/`, and their results summarised here.
