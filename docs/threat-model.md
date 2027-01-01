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

## Live BSC Testnet transactions

With `--live-tx` (or `KOVO_LIVE_TX=1`) and a funded testnet key in `BSC_TESTNET_PRIVATE_KEY`, the
With-Kovo trade is broadcast on BSC Testnet (chain 97). Every call, including
`eth_sendRawTransaction` and the receipt polling, goes through Kovo's transport, so it stops when Nym
is down, with no direct fallback.

What this adds to what observers can see:
- **The sponsor is linked to the spending wallet.** The testnet sponsor's top-up is a public
  transfer to the fresh spending wallet, and the sponsor also sends its ERC-5564 announcement. Until
  Privacy Pools replaces the sponsor, anyone can connect the two.
- **The sponsor is linked to the identity too, if it paid the identity's registration gas.**
  `register-identity --live-tx` has the sponsor send that gas, so one sponsor connects the identity
  and the spending wallets on chain. Use the sponsor only on testnet, and treat this link as known.
- **The key itself is never exposed:** it is not stored on the config object, and never printed,
  returned by the website's API, or written to a report. The report writer refuses any file that
  contains it.

The Without-Kovo comparison trade stays a signed dry run, so the identity never spends real funds.

### On-chain x402 settlement

With a `KovoX402Settlement` contract configured, the With-Kovo payment is settled on BSC Testnet
from the spending wallet. Off chain, the seller still receives only the minimal authorization
(`scheme`, `payer`, `signature`, `nonce`, `expiry`, `mac`, plus `txHash`) and no identifying
headers. On chain, the payment itself is public:
- **Who paid whom:** the spending wallet paid the seller's address 0.0001 tBNB, at a public time.
  The spending wallet is fresh for each session, and already linked to the sponsor by its top-up.
- **The resource stays private:** the contract records only a commitment,
  `keccak256(resource || nonce || salt)`. The nonce is public in the `PaymentSettled` event, but the
  salt (the on-chain offer's MAC, keyed by the seller's secret) never goes on chain, so observers
  cannot test known paths such as `/api/v1/alpha`. The payer has the salt from the challenge, and
  the seller recomputes it to check the commitment. Off chain, `resource_url`, `description` and
  `reason` are still never sent.
- **Where the salt travels:** only from the seller to the buyer, in the buyer's own 402 response
  (each request gets its own nonce, so its own salt), and back to the seller in the buyer's
  `X-Payment` header. The agent uses it while paying and does not keep it: its recorded challenge,
  CLI output (including `--json`), SDK and local-proxy results, reports, and the website's data
  all omit it, and the report writer refuses any file that contains it. Tests search every one of
  these outputs, and the on-chain calldata and logs, for every salt the seller issued.
- **The seller's MAC key** derives every salt, so it must stay secret: it lives in a JS-private
  field of the seller, is never serialized with the config, and `KOVO_CHALLENGE_MAC_KEY`, when set,
  must be a random secret of at least 32 characters. Without it, each seller process makes a
  random key.
- **Every transaction goes through the transport:** the payment and the receipt polling go through
  Kovo's transport, so they stop when Nym is down. The seller reads the receipt over its own
  connection.

## What Kovo does not claim

- On-chain address privacy, shielded balances, anonymity, or untraceability.
- MEV protection (trades are signed dry runs in the hosted demo; live trades are on BSC Testnet only).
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
