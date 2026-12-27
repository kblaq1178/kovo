# AGENTS.md: rules for anyone (human or agent) working on Kovo

## What Kovo is
A privacy proxy for AI agents on BNB Chain with three equal protections:
network (Nym mixnet over `socks5h://`), identity (a fresh ERC-5564 spending wallet
separate from the ERC-8004 identity), and payments (scrubbing identifying payment details).
Never drop, downgrade, or describe any of the three as minor. Kovo fails closed.

## Git
- Author and committer for every commit: `AREO kehinde Ebenezer <kblaq1178@users.noreply.github.com>`
  (set in this repository's local git config).
- No `Co-authored-by` trailers or any AI/bot attribution. No AI/bot collaborators.
- Do not push, create a remote repository, or change repository settings without Kehinde's approval.

## Secrets
- `.env`, `.env.*` (except `.env.example`) and `data/` are gitignored. Never commit keys.
- Never print, log, or display private keys or seed phrases. Spending keys are revealed only with an
  explicit unsafe option on a trusted machine, never in reports or screenshots.
- Demo keys are generated locally. Never reuse a real wallet.

## Transactions and publishing
- No real transactions on any network without Kehinde's explicit approval.
- Do not submit to the hackathon, publish a site or package, or post on X without Kehinde's review.

## Windows
- Every command and script must work in Windows PowerShell 5.1 with Node.js 22 and npm.
  Avoid `export`, `chmod`, and `&&` chains in documented commands; give PowerShell equivalents.

## Design and copy
- Very minimalist, original UI; palette `#FFFFFF`, `#F8F9FB`, `#0B0D10`, accent `#FF5500` (sparingly).
- Show desktop and mobile screenshots before any UI change, and wait for approval.
- Plain-word copy. Avoid "anonymous", "untraceable", "MEV protection", and "Nym-protected" unless
  live Nym is actually attached.
- Label every simulated part (Local Mixnet Proxy Harness, signed-not-settled payments, signed dry-run trades).

## Transport
- `KOVO_TRANSPORT=nym` (default): Kovo-mode requests go only through a verified live Nym client.
  If the proxy is down or not verified, every request is stopped. Never fall back to the harness
  or to a direct connection.
- `KOVO_TRANSPORT=harness`: the Local Mixnet Proxy Harness, only when explicitly set, always
  labelled, never described as hiding the IP. Refused when `KOVO_REQUIRE_LIVE_NYM=1`.

## Process
- Build in the milestones of the spec, one at a time, and stop for review after each.
