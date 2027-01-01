# Judge guide

## Read this first: the limits

- **The IP address is hidden only with live Nym.** The online demo uses the Local Mixnet Proxy
  Harness, a labelled local test hop. It shows the wallet and payment protections working, and
  says plainly that it does not hide the IP. The IP change is shown in the saved live Nym report
  and when you run Kovo locally with Nym.
- **Payments are signed but not settled.** The demo seller verifies a real EIP-712 authorization;
  no tokens move.
- **Trades are a signed dry run by default.** They are real PancakeSwap V2 transactions on BSC
  Testnet, simulated and signed, then submitted to a dry-run BEP-322 simulator; the hosted website
  works this way. With live BSC Testnet transactions turned on (`--live-tx` and a funded testnet
  key), the With-Kovo trade is broadcast and mined, with a BscScan link for each transaction.
- **Transactions on BNB Chain stay public,** including trade amounts. Kovo does not claim
  on-chain address privacy, anonymity, or MEV protection.
- **Privacy Pools funding is simulated** and optional.

## A ten-minute path

1. **Read the transport label.** Open the website (or run `npm run kovo -- status`). The label is
   one of: *Live Nym Mixnet* (exit IP proven different from yours), *Local Mixnet Proxy Harness*
   (explicitly selected test hop, IP not hidden), or a stopped state (Nym down or not verified:
   every request refused).
2. **Run Without Kovo.** In the hero, choose *Without Kovo*: the data seller saw the public identity
   wallet and "pre-trade-signal"; the trade was signed by the public identity.
3. **Run With Kovo.** Choose *With Kovo*: the seller saw a new ERC-5564 wallet and no payment
   details; the trade was signed by the same new wallet. The orange cut sits between the public
   identity and the spending wallet. The demo window's *What changed* tab marks only real
   differences.
4. **Download the report and check the four parts.** *Generate the report*, then *Download
   Markdown*. Parts 1 to 4 come first, in the official order. The appendix compares identity,
   payer and swapper. The report states its transport and whether its chain data was live or mock.
5. **Test a lost connection.** *Test a lost connection* (or choose *Nym down*): Kovo is pointed at a
   closed SOCKS5 port and runs all three full tasks. Expected: **3/3 refused · 0 direct fallbacks**.
6. **Try the SDK or the local proxy.**

   ```powershell
   npm run example
   ```
   ```powershell
   npm run proxy
   ```
   ```powershell
   npm run example:proxy
   ```

## Where the evidence is

| Criterion | Where to look |
| --- | --- |
| Network-flow coverage | Report Part 1; `src/lib/kovo/transport/` (socks5h only, fail closed, direct-egress guard, local-DNS trap) |
| Routing report | `reports/live-nym/` (live run), `reports/live-nym-settlement/` (live run with real settlement), `npm run proof`, the website's report |
| End-to-end on BNB Chain | `npm run kovo -- run`, the website demo, `npm test` (202 tests) |
| BNB stack | ERC-8004 identity reads, ERC-5564 spending wallet, x402/B402 seller, BSC JSON-RPC, PancakeSwap V2 + BEP-322 dry run |
