# Kovo

Kovo is a privacy proxy for AI agents on BNB Chain. Point an agent at Kovo, and its paid-data requests, chain reads, and swaps go out through the Nym mixnet instead of from your IP address. Kovo also pays and signs from a fresh spending wallet, so the agent's public identity is not the address that spends, and it removes identifying details from payment requests. If the private connection fails, Kovo stops rather than sending directly.

**Three protections, one connection:** network (Nym mixnet), identity (a separate ERC-5564 spending wallet), and payments (no identifying details).

- **Track:** BNB Chain Privacy Hackathon, Nym: Network Privacy for Wallets, Apps and Agents
- **Demo:** https://kovo-web-production-b1d7bd4b.up.railway.app (hosted on Railway with the Local Mixnet Proxy Harness; live Nym runs on your own computer)
- **Video:** planned, not recorded ([plan](docs/demo-video-plan.md))
- **X post:** draft only, not posted ([draft](docs/submission.md#x-post-draft-thread))
- **Live Nym report:** [saved run](reports/live-nym/kovo-proof-live-nym-2026-12-28T07-27-37-731Z.md), 5 runs per mode, all 8 checks passed ([details](docs/live-nym-verification.md))
- **Live Nym report with real settlement:** [saved run](reports/live-nym-settlement/kovo-proof-live-nym-2027-01-01T08-25-29-348Z.md), 3 runs per mode on BSC Testnet (top-up, announce, x402 payment through `KovoX402Settlement`, swap), all 10 checks passed ([details](docs/live-nym-verification.md#results-with-real-settlement-on-bsc-testnet))
- **Final verification:** 50 of 50 checks against the acceptance criteria ([docs/verification.md](docs/verification.md); rerun with `scripts\verify.ps1`)
- **Code:** https://github.com/kblaq1178/kovo
- **License:** [MIT](LICENSE)

## The problem

An AI agent that trades or buys market data on BNB Chain gives itself away in three ways every time it acts:

1. **Its identity is tied to its spending.** When the agent's public ERC-8004 identity wallet pays for data and signs trades, anyone watching can connect the agent to everything it does.
2. **Its payments reveal what it is doing.** x402/B402 payment requests can carry details such as `resource_url`, `description`, and `reason` ("pre-trade-signal", "CAKE/WBNB 15m alpha snapshot for session strategy").
3. **Its network traffic reveals where it is.** Every request carries the operator's IP address and timing, which can link even "fresh" wallets back to one operator.

Protecting only one of these leaves the others open. Kovo protects all three on the same request.

## Try it in 60 seconds

Windows PowerShell (Node.js 22):

```powershell
git clone https://github.com/kblaq1178/kovo.git
```
```powershell
cd kovo
```
```powershell
npm install
```
```powershell
$env:KOVO_TRANSPORT = "harness"
```
```powershell
npm run kovo -- run
```

This runs the three tasks without and with Kovo and prints what changed, then the lost-connection test. `KOVO_TRANSPORT=harness` selects the **Local Mixnet Proxy Harness**, a local test hop: the wallet and payment protections are real, but it does **not** hide your IP address. For that, run the Nym client (below).

![Kovo website, hero with Kovo on](design/screenshots-site/desktop-hero-with.png)

*The website's hero: each dot is a request. The orange cut separates the public identity from the spending wallet; the dotted field is the mixnet (here labelled as the test connection).*

## Architecture

```
Operator's agent
   |   Kovo SDK  /  local proxy (127.0.0.1:8787)  /  CLI  /  website API
   v
Kovo core
   - session: ERC-8004 identity wallet  ->  fresh ERC-5564 stealth spending wallet (Kovo mode)
   - payment scrubber: identifying headers, resource_url / description / reason
   - fail-closed socks5h:// transport (no direct fallback, no local DNS)
   |
   |  socks5h://127.0.0.1:1080                                    [MIXNET]
   v
nym-socks5-client (WSL2 on Windows)  ->  Nym mixnet  ->  exit
                                                         |-- Flow 1: paid-data seller (x402/B402)
                                                         |-- Flow 2: BSC mainnet + testnet JSON-RPC
                                                         |-- Flow 3: trade (BEP-322 dry run, or broadcast on BSC Testnet)
                                                         +-- IP echo service (once per flow)

[CLEARNET, declared]  direct IP baseline to the echo service
[CLEARNET, declared]  browser <-> the website's own API
[CLEARNET, declared]  the Without-Kovo comparison runs
[CLEARNET, setup]     Harbourmaster provider lookup by the start-nym scripts
```

Kovo never changes route on its own. With `KOVO_TRANSPORT=nym` (the default), if the Nym client is down or its exit IP is not proven different from yours, every Kovo-mode request is refused with `KovoFailClosedError`.

## What is real and what is simulated

| Part | Real | Simulated or limited |
| --- | --- | --- |
| SOCKS5 transport | Real client, `socks5h://` with DNS at the proxy, fail closed | none |
| Live Nym | Official `nym-socks5-client` 1.1.91; labelled "Live Nym Mixnet" only when the exit IP differs from the direct IP | |
| Local Mixnet Proxy Harness | A real local SOCKS5 hop with simulated latency | Not Nym; does not change the IP. Only when `KOVO_TRANSPORT=harness` is set |
| ERC-5564 spending wallet | Real derivation, view tags, key recovery (checked against an independent implementation) | none |
| ERC-8004 identity | Persistent local identity wallet; live BSC registry and balance reads. `kovo register-identity --live-tx` registers it on the BSC Testnet registry (`0x8004A818…BD9e`, AgentIdentity 2.0.0) and records the agent ID | Testnet only. A dry run without `--live-tx`. The testnet sponsor pays its gas, which links them on chain |
| Paid data (x402/B402) | HTTP 402 challenge, EIP-712 authorization, server-side verification, receipt. With live transactions and a deployed `KovoX402Settlement` (`KOVO_X402_SETTLEMENT_ADDRESS`), the With-Kovo payment is **settled on BSC Testnet**: 0.0001 tBNB through the contract, and the seller checks the mined `PaymentSettled` log before serving | Otherwise **payments are signed but not settled**; no tokens move. The Without-Kovo payment is always signed only. On chain, the payment records only a salted commitment to the resource, which observers cannot match to a path |
| Chain reads | Live BSC mainnet and testnet JSON-RPC | none |
| Trade | Real PancakeSwap V2 calldata, `eth_call` / `eth_estimateGas`, signed transaction, on BSC Testnet (WBNB → BUSD) by default. With `KOVO_LIVE_TX=1` (or `--live-tx`), the With-Kovo trade is **broadcast on BSC Testnet and mined**, with a BscScan link | Without live transactions: **signed dry run, not broadcast**, submitted to a dry-run BEP-322 simulator. The Without-Kovo trade is always a dry run. Mainnet (`KOVO_CHAIN=bsc-mainnet`) is dry run only |
| ERC-5564 announce | With live transactions, a real `announce` on the BSC Testnet Announcer (`0x5564…5564`) for each fresh spending wallet | Sent by the testnet sponsor |
| Funding the spending wallet | With live transactions: a real **testnet sponsor top-up** (0.002 tBNB), labelled "Testnet sponsor top-up (temporary until Privacy Pools)" | **Not unlinkable**: the public top-up links the sponsor and the spending wallet. Privacy Pools replaces it |
| Privacy Pools funding (optional) | Local note, commitment, Merkle inclusion proof | **Simulated.** No deposit |

## Routing report

`npm run proof` (or the website's "Generate the report") writes the Nym track's four-part report as Markdown and JSON:

1. **Outbound flows: mixnet or clearnet**, with every clearnet exception and its reason, the coverage table and the DNS check.
2. **Source IP with and without the mixnet,** over IPv4 and IPv6, in every sample. IP isolation is claimed only for proven live Nym, when every exit differs from every direct address and every address the services saw is a measured Nym exit.
3. **Routing bypass prevention:** the lost-connection test (Kovo pointed at a closed SOCKS5 port, all three flows refused, zero direct fallbacks), plus DNS and payment-detail leak checks.
4. **Latency for three flows:** min, median, p95 and max per flow, with and without Kovo.

Before the long run, a preflight checks every destination directly and through Kovo. Completion checks cover every sample. Live Nym reports go to `reports/live-nym/`; harness reports go to `reports/harness/` (not committed); a report that fails any check goes only to the ignored `reports/tmp/rejected/`. A report that used mock chain data is labelled as mock and can never be saved as a live Nym report.

**Live numbers** (saved live Nym run, median of 5 per mode):

| Task | Without Kovo | Through Nym |
| --- | --- | --- |
| Buying market data | 1.4 s | 4.8 s |
| Checking BNB Chain | 5.0 s | 42.9 s |
| Preparing a trade | 3.5 s | 22.7 s |

Services saw a Nym exit in every run, never the operator's address. Lost connection, in every run: **3/3 refused · 0 direct fallbacks**.

## Threat model in short

With live Nym, the services your agent contacts see a Nym exit instead of your IP; they see a fresh spending wallet instead of the agent's public identity; and they receive no `resource_url`, `description`, `reason`, or identifying headers. Transactions on BNB Chain stay public, including trade amounts, and funding the spending wallet straight from the identity would link the two. Full details: [docs/threat-model.md](docs/threat-model.md).

## Quickstart

### Windows PowerShell

Requirements: Node.js 22, npm, and WSL2 (Ubuntu) for the Nym client. Full guide: [docs/windows.md](docs/windows.md).

```powershell
git clone https://github.com/kblaq1178/kovo.git
```
```powershell
cd kovo
```
```powershell
npm install
```
```powershell
Copy-Item .env.example .env
```

Start the Nym client in WSL2 (first run picks a current provider), and leave the window open:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-nym-wsl.ps1
```

In a second window, confirm live Nym, then run Kovo with live Nym required:

```powershell
npx tsx scripts/check-nym.ts
```
```powershell
$env:KOVO_REQUIRE_LIVE_NYM = "1"
```
```powershell
npm run kovo -- run
```

### Linux and macOS

```bash
git clone https://github.com/kblaq1178/kovo.git
```
```bash
cd kovo
```
```bash
npm install
```
```bash
bash scripts/start-nym.sh
```
```bash
npx tsx scripts/check-nym.ts
```
```bash
KOVO_REQUIRE_LIVE_NYM=1 npm run kovo -- run
```

### The website

```powershell
npm run build
```
```powershell
npm run start
```

Open `http://localhost:3000`. Without Nym running, the page says so and Kovo-mode requests are stopped; set `KOVO_TRANSPORT=harness` first to see the demo with the labelled test connection.

## Reference

### Command line (`npm run kovo -- <command>`)

| Command | What it does |
| --- | --- |
| `status` | Compares the direct IP with the SOCKS5 exit IP; Live Nym Mixnet or stopped |
| `stealth [--label L]` | Prints a fresh ERC-5564 spending address. The key stays hidden unless `--unsafe-print-key` |
| `run [--privacy-pools] [--live-tx]` (or `demo`) | The three tasks without and with Kovo, what changed, and the lost-connection test. `--live-tx` broadcasts the With-Kovo trade on BSC Testnet and prints a BscScan link for each transaction |
| `proof [--out DIR] [--samples N] [--redact-direct-ip] [--live-tx]` | Writes the four-part report (Markdown and JSON). Same as `npm run proof` |
| `proxy [--port 8787]` | Starts the local proxy on 127.0.0.1 |
| `identity` | Reads the public identity wallet, and its BSC Testnet registration, separately from spending runs |
| `register-identity [--live-tx]` | Registers the ERC-8004 identity on BSC Testnet, or shows the existing registration. A dry run without `--live-tx` |
| `deploy-x402 [--live-tx]` | Deploys `KovoX402Settlement` (`contracts/KovoX402Settlement.sol`) on BSC Testnet from the testnet sponsor and prints its address. A gas estimate without `--live-tx` |
| `serve-demo [--port 8790] [--trust-proxy]` | Serves only the demo seller and trade simulator (for a live Nym run; `--trust-proxy` behind the tunnel) |

Add `--json` to `status`, `stealth`, `run`, `identity` or `register-identity` for machine-readable output.

### Live BSC Testnet transactions

Off by default: without them, every trade is a signed dry run and nothing is sent. To turn them on,
put a **testnet-only** wallet's key, funded from a BSC Testnet faucet, in `.env` as
`BSC_TESTNET_PRIVATE_KEY`, then pass `--live-tx` (or set `KOVO_LIVE_TX=1`). For each run, the
With-Kovo trade then does the following on chain 97, every request through Kovo's transport (Nym,
or stopped):
1. the testnet sponsor tops up the fresh spending wallet with 0.002 tBNB;
2. it announces the wallet on the ERC-5564 Announcer;
3. the spending wallet swaps 0.0005 tBNB for BUSD on PancakeSwap V2.

Kovo waits for each receipt and links it on `testnet.bscscan.com`.

The same spending wallet also settles the x402 payment on chain, through `KovoX402Settlement`
deployed on BSC Testnet at
[`0x28c7486AcbfA3a555f183A5E5a74Cc4D3F7EdaAA`](https://testnet.bscscan.com/address/0x28c7486AcbfA3a555f183A5E5a74Cc4D3F7EdaAA)
(recorded in `CONTRACTS.x402Settlement`; `KOVO_X402_SETTLEMENT_ADDRESS` overrides it, and `none`
turns it off). One 0.002 tBNB top-up covers both, so a session mines four transactions: the top-up,
the announce, `KovoX402Settlement.pay` (0.0001 tBNB), and the swap. The contract is compiled with
solcjs (`npm run contracts`); the ABI and bytecode are in `src/lib/kovo/contracts/x402-settlement.ts`.

The key is never printed,
returned by the website's API, or written to a report. The sponsor's top-up is public and links it
to the spending wallet; Privacy Pools replaces it. The website broadcasts only when
someone clicks "Run the demo", at most once a minute.

### SDK

```ts
import { createKovoClient } from "./src/sdk";

const kovo = createKovoClient({ socks5Url: "socks5h://127.0.0.1:1080", mode: "kovo" });
await kovo.deriveStealthWallet("agent-session");
await kovo.fetchPaidAlpha(process.env.KOVO_ALPHA_URL!);
await kovo.rpc("eth_blockNumber");
await kovo.submitPrivateSwap({ amountInWei: 10n ** 15n });
await kovo.close();
```

Methods: `status`, `deriveStealthWallet`, `fetchPaidAlpha`, `rpc`, `submitPrivateSwap`, `forward`, `identityCheck`, `runComparison`, `runFailClosedKillSwitch`, `runProofHarness`, `prepareCompliantFunding`, `close`. In Kovo mode every method that sends anything throws `KovoFailClosedError` when Nym is down. Example: `npm run example`.

### Local proxy (`npm run proxy`, `http://127.0.0.1:8787`)

| Endpoint | What it does |
| --- | --- |
| `GET /status` | Transport state and label |
| `GET /alpha` | Paid-data flow through Kovo |
| `POST /rpc` | JSON-RPC through Kovo (`?chain=testnet` for testnet) |
| `POST /swap` | Trade dry run through Kovo |
| `POST /forward` | Any HTTPS URL through Kovo |

Always Kovo mode; the agent's own headers are never forwarded; HTTP 503 with `failClosed: true` when Kovo stops a request. Example: `npm run example:proxy`.

### Settings

See [.env.example](.env.example). The main ones: `NYM_SOCKS5_URL` (must be `socks5h://`), `KOVO_TRANSPORT` (`nym` or `harness`), `KOVO_REQUIRE_LIVE_NYM`, `BSC_RPC_URL`, `BSC_TESTNET_RPC_URL`, `IP_ECHO_URL`, `KOVO_PUBLIC_BASE_URL`, `KOVO_ALPHA_URL`, `KOVO_BEP322_URL`, `KOVO_TRUST_PROXY` (only behind a tunnel or hosting proxy).

## Tests

```powershell
npm run typecheck
```
```powershell
npm test
```
```powershell
npm run build
```

The test suite covers the ERC-5564 derivation (with a vector from an independent implementation), payment scrubbing, the x402 seller (wrong signer, expired, tampered, reused nonce), the PancakeSwap calldata and dry run, the BEP-322 simulator, `socks5://` refusal, transport labels, fail closed and the lost-connection test, the report's part order and mock-data labels, the SDK, CLI, local proxy, and every website API route. CI runs the same checks on Ubuntu and Windows with Node 22.

## Repository layout

```
bin/kovo.mjs            CLI entry
src/lib/kovo/           core: config, crypto (identity, stealth), session, transport, x402,
                        seller, rpc, swap, bep322, flows, proof
src/sdk/                createKovoClient
src/cli/                commands
src/proxy/              local proxy
src/privacy/            optional simulated Privacy Pools funding
src/server/, src/app/   website and API routes
examples/               SDK agent, local-proxy agent
scripts/                proof, start-nym (sh, ps1, WSL2), check-nym, live-nym-run.ps1, verify.ps1
docs/                   judge guide, threat model, live Nym verification, final verification, Windows, hosting, submission, demo video plan
design/                 design proposal, mockups, screenshots
reports/live-nym/       the saved live Nym report (after the live run)
reports/live-nym-settlement/  the live Nym run with real BSC Testnet transactions and settlement
tests/
```

## Limitations

- Transactions on BNB Chain remain public, including trade amounts.
- Sending funds straight from the public wallet to the spending wallet can link the two.
- Nym adds seconds of latency, so Kovo is not for high-frequency trading.
- Even with the IP hidden, a service can try to link requests by timing.
- Kovo cannot protect against a compromised operator machine.
- In this demo, payments are signed but not settled, and Privacy Pools funding is simulated. Trades are signed dry runs unless live BSC Testnet transactions are turned on; then the testnet sponsor that funds each spending wallet is visible on chain and links them.
- The ERC-8004 identity is not registered on-chain in the demo.

## License

MIT. Copyright (c) 2026 Kehinde Areo. See [LICENSE](LICENSE).
