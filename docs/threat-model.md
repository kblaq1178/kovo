# Threat model

## Who Kovo protects against

The services an AI agent talks to, and anyone who can observe those services or the network
around them: a paid-data seller, a BSC RPC provider, a trade-submission endpoint, and outside
observers who combine what they see.

## What Kovo protects

| Leak | Without Kovo | With Kovo (live Nym) |
| --- | --- | --- |
| **Where requests come from** | Every service sees the operator's IP address. | Requests leave through the Nym mixnet; services see a Nym exit IP. DNS is resolved at the proxy (`socks5h://`), so destination lookups do not leave the operator's machine. Exits are measured over IPv4 and IPv6, and the report accepts an address the services saw only if it was measured through Nym. |
| **Who is paying and signing** | The public ERC-8004 identity wallet pays for data and signs trades. | A fresh ERC-5564 spending wallet pays and signs. The identity wallet never pays or signs. |
| **What the agent was doing** | Payment requests carry `resource_url`, `description`, `reason`, and identifying headers (`user-agent`, `x-agent-id`, ...). | All are removed on every request. The payment authorization carries only `scheme`, `payer`, `signature`, `nonce`, `expiry`, `mac`. |
| **A dropped connection** | n/a | Kovo refuses to send. It never falls back to a direct connection or to the test harness. |

## What destinations still see

- **The data seller:** a valid payment authorization from the spending wallet, the time of the
  request, and the Nym exit IP. It knows which resource was requested, because that is the URL.
- **The RPC provider:** the chain reads themselves, including the spending wallet's address (its
  balance and nonce), the exit IP, and timing.
- **The trade endpoint:** the signed transaction, including the spending wallet, the trade and its
  amount.
- **Everyone:** on-chain transactions are public. If the spending wallet is funded straight from
  the identity wallet, the two are linked on-chain.

## Remaining limitation: timing

Hiding the IP address does not hide **when** requests arrive. An RPC provider or other service that
sees several requests close together can try to link them, even through Nym. Kovo reduces this in
two ways:

- In Kovo mode, the normal spending run never sends the identity address. The identity wallet's
  balance and nonce are read only by a separate identity check (`npm run kovo -- identity`, or
  `identityCheck()` in the SDK), which runs only when requested. A test enforces that a normal
  Kovo run never sends the identity address to the RPC provider, the seller, or the simulator.
- Each session uses a new spending wallet.

Kovo does not add artificial delays or cover traffic of its own. An operator who wants to separate
an identity check from spending should run it at a different time.

## Clearnet exceptions

| Exception | Why |
| --- | --- |
| Direct IP baseline to the echo service | Measures the operator's real IP so the report can compare it. Carries no agent traffic. In saved live reports the operator's IP is fully masked. |
| Browser to the website's own API | The page talks to its own server, which then runs the flows. |
| The Without-Kovo comparison runs | Deliberately direct, to show what leaks without Kovo. |
| Harbourmaster provider lookup | Made by the start-nym scripts before the Nym client starts; not by Kovo while running. |

Any other direct request in Kovo mode is blocked and counted; the report lists it as a failure.

## What Kovo does not claim

- On-chain address privacy, shielded balances, anonymity, or untraceability.
- MEV protection (trades are signed dry runs in the demo).
- Protection against a compromised operator machine, or against the Nym network itself being
  compromised.
- IP protection from the Local Mixnet Proxy Harness, which is a labelled local test hop.
- Settlement: payments are signed authorizations; no tokens move.

## Trust notes for the demo services

- The demo seller and trade simulator trust `X-Forwarded-For` **only when explicitly configured**
  to run behind a tunnel or hosting proxy (`KOVO_TRUST_PROXY=1`, or `serve-demo --trust-proxy`).
  Then the caller IP comes from its first non-loopback entry and the header is not counted as one
  the agent sent. Otherwise the caller IP is the connection's own address and a non-loopback
  forwarding header counts as an identifying header the caller sent. Every report records which
  rule applied. The caller IP is used only to show what the service observed, never for routing.
- The website never trusts forwarded host headers. Flows 1 and 3 use `KOVO_PUBLIC_BASE_URL` when it
  is set, otherwise the server's own loopback address.
