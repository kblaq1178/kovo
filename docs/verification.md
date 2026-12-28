# Final verification (Milestone 9)

How the build was checked against the acceptance criteria in section 12 of the spec, and what the
check found. Nothing was pushed, deployed, published, submitted or broadcast.

## Run it yourself (Windows PowerShell)

From the Kovo folder, with no Nym client needed:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify.ps1
```

The script runs `npm ci`, typecheck, tests and build, then starts the website and checks it with
the labelled Local Mixnet Proxy Harness:
- the demo in both modes;
- the lost-connection test;
- the background report and its downloads.

Next, it runs every CLI command, the SDK example agent, the local proxy with its example agent, and
`serve-demo`. Then it checks the following:
- Kovo with the default transport stops every request when Nym is not running.
- The saved live Nym report meets criterion 4.
- The website copy uses no banned words and labels simulated parts.
- The identity private key appears in no commit, tracked file, report, log or API response. Only
  counts are printed.
- Every commit uses only Kehinde's git identity.

It prints one line per check and a summary per criterion, keeps logs in `reports\tmp\verify\`
(ignored by git), and exits 0 only if every check passes. `-SkipInstall` skips `npm ci`.

## Results (2026-12-28)

Run in PowerShell 7.7 with Node.js 22.24 on Linux:
- **Live data:** BSC mainnet (live blocks).
- **Local stand-ins:** the testnet RPC and the IP echo, because this environment cannot reach
  `bsc-testnet.bnbchain.org` or `api.ipify.org`. Both were reached live in the saved Nym run.

**50 checks, 0 failed.** The PowerShell 5.1 run on Windows is Kehinde's to confirm; CI also runs
`npm ci`, typecheck, tests and build on `windows-latest`.

| # | Criterion | Result | Evidence |
| --- | --- | --- | --- |
| 1 | Install, typecheck, test, build; CI | pass | `npm ci`, `typecheck`, 152 tests, `build`; CI on Ubuntu and Windows with Node 22. |
| 2 | Without Kovo | pass | Website and CLI: three tasks done; payer and signer are the identity; the seller received `resource_url`, `description`, `reason`. |
| 3 | With Kovo | pass | Website and CLI: three tasks done. A fresh ERC-5564 wallet (scheme 1; key recovery and view tag verified), new on every run, pays and signs. The seller received none of the three, and no identifying headers. |
| 4 | Live Nym | pass | Saved live report: three flows left through the Nym exit; the echo IP differed in every flow; 10 of 10 addresses the services saw were measured exits; 8 of 8 checks passed; file unchanged since commit. |
| 5 | Harness labelled; no Nym claim | pass | Website, CLI and reports say **Local Mixnet Proxy Harness** and claim no exit. Without a Nym client, the default transport reports "SOCKS5 unreachable: requests stopped". |
| 6 | Lost-connection test | pass | "3/3 refused · 0 direct fallbacks" on the website, in the CLI, and in the harness and live reports. With no Nym client, every task is refused with `KovoFailClosedError`. |
| 7 | Report: four parts, Markdown and JSON | pass | Parts 1–4 in order, from `npm run proof`, the website download, and the live report. |
| 8 | SDK example, local proxy and example, CLI | pass | `status`, `stealth` (no key printed), `identity`, `run`, `proof`, `serve-demo` (HTTP 402), `proxy`, `npm run example`, `npm run example:proxy`. |
| 9 | Website: design, copy, desktop and mobile | pass, with findings below | In Chromium on desktop (1440 px) and iPhone 13 emulation, the following all worked: the hero modes (With Kovo, Without Kovo, Nym down), the demo, the lost-connection test, report generation and download, and the saved live run card. There were no console errors, no horizontal overflow and no banned words. |
| 10 | No private keys; `.env` and `data\` ignored | pass | 18 commits, 62 report and log files scanned: 0 matches. A key planted in an ignored file was found, so the scan works. |
| 11 | Git identity | pass | Every commit is authored and committed by `AREO kehinde Ebenezer <kblaq1178@users.noreply.github.com>`. No trailers, no remote. |

### A fully live attempt in this environment

After allowing `bsc-testnet.bnbchain.org`, `api.ipify.org` and `api6.ipify.org` in this cloud
environment, the script was run again with no stand-ins. The hosts answered through the
environment's HTTPS proxy (the testnet returned chain ID 97). However, Kovo opens its own
connections, and the container's DNS could not resolve those names. So 5 checks failed: chain
reads in the demo and the CLI, `kovo identity`, and `npm run proof`.

This is a limit of the container, not of Kovo. Kovo also behaved as designed:
- **Kovo mode:** every affected request was stopped, never retried directly.
- **Direct comparison:** only its DNS failures were retried, and each retry was recorded (6 in the
  preflight).
- **The proof run:** it stopped at the preflight and wrote nothing.

On Kehinde's PC these hosts resolve normally, as in the saved live Nym run.

### First Windows run (Windows PowerShell 5.1, Node.js v26.13.0)

47 of 50 checks passed, including every website, CLI, SDK, proxy, fail-closed, saved live report
and git identity check. The three that failed were Windows problems in the test and verification
scripts, now fixed:

1. **`npm test`: 9 CLI test failures.**
   - 8 tests hit Vitest's 5-second default while starting CLI processes. CLI tests now allow
     120 seconds per test and 30 seconds per child process; a child that runs over is stopped, and
     all children are stopped and waited for before cleanup.
   - The `serve-demo` (and `proxy`) test expected a clean exit, but on Windows `child.kill()` ends
     the process without running its shutdown code. The tests now ask the server to stop with a
     "stop" message over Node's IPC channel, which works the same on Windows. Normal use is
     unchanged: Ctrl+C and SIGTERM still stop it cleanly.
   - Temp-folder cleanup threw `EPERM`; it now runs after the children exit, with retries.
2. **Node.js version:** the check now accepts Node.js 22 or newer.
3. **"Nothing pushed":** a clone of `kovo.bundle` has the bundle file as `origin`. Only a network
   remote (`http`, `https`, `ssh`, `git`, or `user@host:path`) now counts as pushed.
4. **Key-like value search:** Windows PowerShell 5.1 dropped the double quotes inside the
   `git grep` pattern; the pattern is now passed to git in a file.

### Second Windows run

All 15 test files and all 152 tests passed, and the other 49 checks passed. `verify.ps1` still
reported `npm test` as failed: on Windows, Node's color libraries turn colors on even when output
is piped. The color codes inside "Tests  152 passed" stopped the summary line from matching.
`verify.ps1` now turns colors off (`NO_COLOR=1`), strips any color codes from captured output, and
shows the exit code when a check fails.

## Findings for review

1. **The full harness label is hidden on mobile until a demo runs.** On phones, the sidebar showing
   the transport, both wallets and "Mock chain data" is hidden. The navigation shows the short label
   "Test connection", and the full label "Local Mixnet Proxy Harness" appears only after the first run.
   - **Proposal:** show the sidebar on mobile as a compact strip under the demo tabs, or show the full
     label in the mobile navigation.
2. **Copy:** a row label reads "Resource_url the seller received". Proposal: "resource_url the seller
   received", matching the report.
3. **Seller IP in the hosted demo:** the website's own seller can't see the connection's address
   (its routes don't expose it), so without `KOVO_TRUST_PROXY=1` the "IP address the seller saw" row
   reads "not recorded". `kovo serve-demo` does see it. **Resolved:** the Railway deployment sets
   `KOVO_TRUST_PROXY=1`, and the row now shows the address Railway's proxy reports.

Findings 1 and 2 were fixed in commit `f4cf8bc`.

## Live deployment

The website runs on Railway at https://kovo-web-production-b1d7bd4b.up.railway.app. Every check on the live site passed: the harness
label, the demo in both modes, the lost-connection test, the saved live report files (byte for byte),
and a fresh harness report. Details: [hosting.md](hosting.md).
