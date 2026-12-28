# Submission notes (draft, for Kehinde's review)

Nothing here has been submitted or published.

## The four required links

| Link | Status |
| --- | --- |
| Project codebase | Not pushed yet (needs approval) |
| App website | Not deployed yet (plan: [hosting.md](hosting.md)) |
| X post introducing the product | Draft below, not posted |
| Video pitch | Not recorded yet (plan in Milestone 9) |

## How Kovo maps to the Nym track criteria

| Criterion (weight) | What Kovo shows |
| --- | --- |
| Network-flow coverage (30%) | All three agent flows (paid data, BSC RPC reads, trade submission) plus the per-flow IP check go through `socks5h://` to the Nym client. Kovo-mode requests fail closed; direct requests and local DNS lookups are blocked and counted. Every clearnet exception is listed with its reason. |
| Routing report (25%) | The four-part report from `npm run proof` and the website, in Markdown and JSON, with the saved live Nym run in `reports/live-nym/`. |
| End-to-end on BNB Chain (25%) | Both modes work end to end; identity and spending wallets; SDK, local proxy, CLI, two example agents; 151 automated tests; CI on Ubuntu and Windows. |
| Use of the BNB stack (20%) | ERC-8004 identity reads, ERC-5564 stealth spending wallet, x402/B402 payment authorization, BSC JSON-RPC (mainnet and testnet), PancakeSwap V2 trade with BEP-322 private submission (dry run). |

## X post (draft)

> Kovo protects BNB Chain AI agents across identity, payments, and network traffic. It routes the
> agent's requests through Nym, pays from a separate spending wallet, and strips identifying
> payment details, then proves it with a side-by-side report.
