# Submission notes (draft, for Kehinde's review)

Nothing here has been submitted, posted or published. Kehinde reviews and submits.

- **Event:** BNB Chain Privacy Hackathon on HackQuest.
- **Track:** Nym: Network Privacy for Wallets, Apps and Agents.
- **Deadline:** submissions close January 15, 2027 at 23:59 UTC (January 16, 12:59 AM WAT).
  Planned: record the video by January 13, submit on January 14.

## The four required links

| Link | Status | Needs |
| --- | --- | --- |
| Project codebase | https://github.com/kblaq1178/kovo (MIT) | Kehinde pushes the final bundle from Windows. |
| App website | https://kovo-web-production-b1d7bd4b.up.railway.app | Deployed on Railway ([hosting.md](hosting.md)); checked live on 2026-12-28. |
| X post | Drafted below | Kehinde posts it after the video and website are live. |
| Video pitch | Planned ([demo-video-plan.md](demo-video-plan.md)) | Recorded on Kehinde's PC with live Nym. |

## HackQuest form (draft answers)

**Project name:** Kovo

**Tagline (one line):** A privacy proxy for AI agents on BNB Chain: Nym for the network, a separate
spending wallet, and payments without identifying details.

**Short description (about 50 words):**
Kovo protects an AI agent on BNB Chain in three ways at once. It sends the agent's requests through
the Nym mixnet, pays and trades from a fresh ERC-5564 spending wallet instead of its ERC-8004
identity, and removes identifying details from its x402/B402 payments. If Nym is unavailable, Kovo
stops every request instead of sending it directly.

**Long description:**

> AI agents that buy data and trade on BNB Chain give themselves away three ways. Every service sees
> the operator's IP address. The same public identity pays for data and signs trades, so its activity
> links together. And x402 payments carry details such as what the agent is buying and why.
>
> Kovo fixes all three. Network: the agent's three flows (paid data, BSC JSON-RPC reads, and trade
> submission) go to the Nym client over `socks5h://`, so DNS is resolved by Nym and services see a
> Nym exit. Identity: each session derives a fresh ERC-5564 stealth spending wallet, separate from the
> agent's ERC-8004 identity. Payments: Kovo removes `resource_url`, `description`, `reason`, and
> identifying headers, so the authorization carries only what the seller needs to verify it.
>
> Kovo fails closed. If the Nym client is down or not verified, every request is stopped; there is no
> fallback to a direct connection. Kovo counts any direct attempt and any local DNS lookup, and the
> lost-connection test proves it: 3/3 refused, 0 direct fallbacks.
>
> Every claim is checked in a four-part routing report (flows, source IP, bypass prevention,
> latency), generated from the website or with `npm run proof`. The saved live Nym run (5 runs per
> mode, live BSC data) passed all 8 checks: services saw a Nym exit, never the operator's address;
> the seller received no payment details; and each run paid and signed with its own new wallet.
>
> Kovo ships as a TypeScript SDK, a local HTTP proxy that any language can use, a CLI, and two example
> agents, with 202 automated tests and CI on Ubuntu and Windows.
>
> Honest limits: transactions on BNB Chain stay public; Nym adds seconds per request; payments are
> signed but not settled. In the hosted demo, the PancakeSwap trade is a signed dry run, submitted to
> a BEP-322 simulator. Run locally with a funded testnet key, the With-Kovo trade is broadcast on BSC
> Testnet, funded by a testnet sponsor whose public top-up links it to the spending wallet until
> Privacy Pools replaces it.

**Tech stack:** TypeScript, Node.js 22, Next.js, viem, @noble/curves, Nym (`nym-socks5-client`,
SOCKS5 with remote DNS), ERC-8004, ERC-5564, x402/B402 (EIP-712), BSC JSON-RPC, PancakeSwap V2,
BEP-322.

**How to verify (for judges):** [judge-guide.md](judge-guide.md). The saved live report is in
`reports/live-nym/`; anyone can regenerate the harness report with `npm run proof`.

## How Kovo maps to the Nym track criteria

| Criterion (weight) | What Kovo shows |
| --- | --- |
| Network-flow coverage (30%) | All three agent flows (paid data, BSC RPC reads, trade submission) plus the per-flow IP check go through `socks5h://` to the Nym client. Kovo-mode requests fail closed; direct requests and local DNS lookups are blocked and counted. Every clearnet exception is listed with its reason. |
| Routing report (25%) | The four-part report from `npm run proof` and the website, in Markdown and JSON, with the saved live Nym run in `reports/live-nym/`. |
| End-to-end on BNB Chain (25%) | Both modes work end to end; identity and spending wallets; SDK, local proxy, CLI, two example agents; 202 automated tests; CI on Ubuntu and Windows. |
| Use of the BNB stack (20%) | ERC-8004 identity reads, ERC-5564 stealth spending wallet, x402/B402 payment authorization, BSC JSON-RPC (mainnet and testnet), PancakeSwap V2 trade with BEP-322 private submission (dry run). |

## Results from the saved live Nym run

| | Without Kovo (median) | Through Nym (median) |
| --- | --- | --- |
| Buying market data | 1.4 s | 4.8 s |
| Checking BNB Chain | 5.0 s | 42.9 s |
| Preparing a trade | 3.5 s | 22.7 s |

Details and context: [live-nym-verification.md](live-nym-verification.md). A proposal to reduce the
number of sequential requests through Nym was made and deferred, so that the code matches this report.

## X post (draft thread)

Each post is under 280 characters (links counted as 23). Attach the video to the first post. Tags
and hashtags are optional, for Kehinde to decide.

**1/4**
> Kovo is a privacy proxy for AI agents on BNB Chain.
>
> It routes the agent's requests through the Nym mixnet, pays and trades from a fresh spending
> wallet, and strips identifying details from its payments.
>
> If Nym drops, Kovo stops. Nothing goes out directly.

**2/4**
> A live run through Nym, 5 runs per mode, all 8 checks passed:
>
> - services saw a Nym exit, not my IP
> - seller got no resource_url, description or reason
> - payer: a new ERC-5564 wallet, not my ERC-8004 identity
> - lost connection: 3/3 refused, 0 direct fallbacks

**3/4**
> What Kovo doesn't do: transactions on BNB Chain stay public, and Nym adds seconds per request, so
> it isn't for high-frequency trading.
>
> In the demo, payments are signed but not settled, and the trade is a signed dry run.

**4/4**
> Built for the BNB Chain Privacy Hackathon (Nym track).
>
> SDK, local proxy, CLI, and a four-part routing report you can generate yourself.
>
> Code: https://github.com/kblaq1178/kovo
> Try it: https://kovo-web-production-b1d7bd4b.up.railway.app

## Before submitting (each step needs Kehinde)

1. License: MIT (decided; `LICENSE` is in the repository).
2. Push to https://github.com/kblaq1178/kovo from Windows; check the repository on GitHub shows only Kehinde's identity.
3. Website: deployed on Railway at https://kovo-web-production-b1d7bd4b.up.railway.app. The page says **Local Mixnet Proxy Harness**
   (no Nym client on the host) and shows the saved live run (checked on 2026-12-28).
4. Record the video ([demo-video-plan.md](demo-video-plan.md)); check that no direct IP address or key
   is visible.
5. Post the X thread with the links.
6. Fill in the HackQuest form with the four links and the text above; submit on January 14.
