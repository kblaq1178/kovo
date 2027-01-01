# Kovo on Windows (PowerShell)

Every command below works in Windows PowerShell 5.1 and PowerShell 7. Run them one per line
from the repository folder. Kovo needs Node.js 22 and npm.

## Install and check

```powershell
npm install
```
```powershell
npm run typecheck
```
```powershell
npm test
```
```powershell
npm run build
```

## Settings

Copy the example settings once, then edit `.env` in any editor. `.env` is never committed.

```powershell
Copy-Item .env.example .env
```

To set a value for the current PowerShell window only:

```powershell
$env:NYM_SOCKS5_URL = "socks5h://127.0.0.1:1080"
```
```powershell
$env:KOVO_REQUIRE_LIVE_NYM = "1"
```

`NYM_SOCKS5_URL` must start with `socks5h://`. Kovo refuses `socks5://`, because that resolves
DNS on your computer instead of at the proxy.

## Transport: what Kovo does when Nym is not available

| `KOVO_TRANSPORT` | Nym client state | What Kovo does |
| --- | --- | --- |
| `nym` (default) | Running, exit IP differs from yours | **Live Nym Mixnet**: requests go through Nym. |
| `nym` | Not running | **Stops every request.** Nothing is sent directly or through the test proxy. |
| `nym` | Answers, but exit IP not proven different | **Stops every request.** Not labelled Nym. |
| `harness` | n/a | **Local Mixnet Proxy Harness**: a local test hop. It does not hide your IP. |
| `harness` + `KOVO_REQUIRE_LIVE_NYM=1` | n/a | **Stops every request.** |

Kovo never changes transport on its own. The harness is used only when you set
`KOVO_TRANSPORT=harness`.

## Run the Nym client in WSL2

Kovo runs in PowerShell. The official `nym-socks5-client` (version 1.1.91, release
`nym-binaries-v2026.24-kyoto`) is published as a Linux binary, so it runs inside WSL2.
WSL2 forwards `127.0.0.1:1080` to Windows, so Kovo keeps using `socks5h://127.0.0.1:1080`.

### 1. Install WSL2 with Ubuntu (once)

In an administrator PowerShell window, then restart Windows when asked:

```powershell
wsl --install -d Ubuntu
```

Open **Ubuntu** from the Start menu once to create your Linux user.

### 2. Install the Nym client inside WSL2 (once)

From PowerShell (no Ubuntu window needed), one command per line. If you have several Linux
distributions, add `-d Ubuntu` after `wsl` in each command.

Download the official binary into WSL2:

```powershell
wsl -e curl -fL -o /tmp/nym-socks5-client https://github.com/nymtech/nym/releases/download/nym-binaries-v2026.24-kyoto/nym-socks5-client
```

Install it on the PATH with the right permissions (runs as root inside WSL2, so no `sudo`
password prompt):

```powershell
wsl -u root -e install -m 755 /tmp/nym-socks5-client /usr/local/bin/nym-socks5-client
```

Check the version. It must show `Build Version: 1.1.91`:

```powershell
wsl -e nym-socks5-client --no-banner --version
```

The same steps inside an **Ubuntu** window, if you prefer: `curl -fL -o nym-socks5-client <URL>`,
then `sudo install -m 755 nym-socks5-client /usr/local/bin/`.

### Line endings

The repository's `.gitattributes` keeps shell scripts (`*.sh`) in LF line endings on Windows, which
bash in WSL2 needs. If a checkout made before that file existed fails with
`set: pipefail: invalid option name`, restore the script with LF endings:

```powershell
Remove-Item scripts\start-nym.sh
```
```powershell
git checkout -- scripts/start-nym.sh
```

### 3. Start it from PowerShell

From the Kovo folder, after `npm install`:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-nym-wsl.ps1
```

The first run picks a current Network Requester provider from Nym's Harbourmaster
(`https://mainnet-node-status-api.nymtech.cc/v2/services`) on the Windows side, then initializes
the client inside WSL2 once. Later runs re-check that the saved provider is still current.
Leave this window open; Ctrl+C stops the client.

To pick a new provider:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-nym-wsl.ps1 -Reinit
```

To use a provider you chose yourself:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-nym-wsl.ps1 -Provider "<address>"
```

Do not copy provider addresses from older Nym documentation examples; they are stale.
If you have several Linux distributions, add `-Distro Ubuntu`.

### 4. Check that Windows reaches the proxy

Open a **second** PowerShell window in the Kovo folder. Wait until the Nym window reports that
the client is connected (this can take up to a minute), then:

1. The port is open from Windows (`TcpTestSucceeded` must be `True`):

   ```powershell
   Test-NetConnection -ComputerName 127.0.0.1 -Port 1080
   ```

2. Kovo's own check: it speaks SOCKS5 to the proxy, then compares your direct IP with the
   exit IP through the proxy. It ends with `Result: Live Nym Mixnet` only when they differ:

   ```powershell
   npx tsx scripts/check-nym.ts
   ```

3. The same comparison by hand. The two IPs must differ. Use `curl.exe`, not `curl`, which is
   an alias for `Invoke-WebRequest` in Windows PowerShell 5.1:

   ```powershell
   curl.exe https://api.ipify.org?format=json
   ```
   ```powershell
   curl.exe --socks5-hostname 127.0.0.1:1080 https://api.ipify.org?format=json
   ```

### If Windows cannot reach the proxy

- Confirm the client is listening inside WSL2 (look for `127.0.0.1:1080`):

  ```powershell
  wsl -e ss -ltn
  ```

- If it is listening in WSL2 but `Test-NetConnection` fails, localhost forwarding is off.
  Create or edit `%USERPROFILE%\.wslconfig` so it contains:

  ```ini
  [wsl2]
  localhostForwarding=true
  ```

  On Windows 11 22H2 or later you can instead use `networkingMode=mirrored` under `[wsl2]`.
  Then restart WSL and start the client again:

  ```powershell
  wsl --shutdown
  ```

- A VPN or firewall product can block localhost forwarding; pause it and check again.

Until the check passes, Kovo stops every Kovo-mode request. That is the intended behaviour:
Kovo never sends them directly, and never switches to the Local Mixnet Proxy Harness on its own.

The client's files live inside WSL2 at `~/.nym/socks5-clients/kovo`.

## Use Kovo from your agent

Command line (all commands also take `--json` where it makes sense):

```powershell
npm run kovo -- status
```
```powershell
npm run kovo -- stealth
```
```powershell
npm run kovo -- run
```
```powershell
npm run kovo -- proof --out .\reports\harness
```
```powershell
npm run kovo -- identity
```

Local proxy on `http://127.0.0.1:8787` (keep this window open), then the example agent that
talks to it over plain HTTP, in a second window:

```powershell
npm run proxy
```
```powershell
npm run example:proxy
```

The SDK example agent:

```powershell
npm run example
```

For quicker local tests with the harness, you can lower its simulated delay:

```powershell
$env:KOVO_HARNESS_LATENCY_MS = "0"
```

## Run the website

Build once, then start it. It listens on `http://localhost:3000`.

```powershell
npm run build
```
```powershell
npm run start
```

For development with live reload:

```powershell
npm run dev
```

By default the website uses live Nym, like the rest of Kovo. If the Nym client is not running,
the page says so and every Kovo-mode request is stopped. To show the demo without Nym, as the
hosted demo does, select the test connection explicitly before starting:

```powershell
$env:KOVO_TRANSPORT = "harness"
```

The page then labels itself "Local test connection, not Nym" and never claims a Nym exit IP.
If the website is served from a public address, set `KOVO_PUBLIC_BASE_URL` to that address.

## Proof report

Runs the three tasks without and with Kovo (three times each by default), the lost-connection
test, and writes the four-part report as Markdown and JSON:

```powershell
npm run proof
```

With live Nym, the report goes to `reports\live-nym\` and needs public seller and simulator URLs
(`KOVO_PUBLIC_BASE_URL`), because a Nym exit cannot reach `127.0.0.1`. With
`KOVO_TRANSPORT=harness` it goes to `reports\harness\` and says plainly that it is not live
Nym traffic. If Kovo stopped every request (Nym not running or not verified), no report is
written. Options:

```powershell
npm run proof -- --samples 5 --privacy-pools
```
```powershell
npm run proof -- --out C:\path\to\folder\harness
```

## Live Nym run

The steps for recording the saved live Nym report (WSL2 Nym client, demo seller and
simulator, temporary tunnel, `scripts/live-nym-run.ps1`) are in
[live-nym-verification.md](live-nym-verification.md). Run them only after approval.

## Live BSC Testnet transactions

Off by default: every trade is a signed dry run until you turn this on. You need a **testnet-only**
wallet; never use a mainnet wallet or your Kovo identity.

1. Open `.env` in Notepad, add the wallet's key on its own line as
   `BSC_TESTNET_PRIVATE_KEY=0x…`, and save. Don't paste the key anywhere else.

   ```powershell
   notepad .env
   ```
2. Check the settings, and see the sponsor's address (Kovo prints the address, never the key):

   ```powershell
   npm run kovo -- status
   ```
3. Send some tBNB to that address from a BSC Testnet faucet. Each live run uses about 0.0021 tBNB:
   a 0.002 tBNB top-up to a fresh spending wallet, plus gas.
4. Dry run of the identity registration (nothing is sent):

   ```powershell
   npm run kovo -- register-identity
   ```
5. Register the identity on BSC Testnet, once:

   ```powershell
   npm run kovo -- register-identity --live-tx
   ```
6. A live run of the three tasks. For a quick check, use the labelled Local Mixnet Proxy Harness
   (your IP is not hidden; the transactions are real):

   ```powershell
   $env:KOVO_TRANSPORT = "harness"
   ```
   ```powershell
   npm run kovo -- demo --live-tx
   ```

   It prints a `https://testnet.bscscan.com/tx/…` link for the sponsor top-up, the ERC-5564
   announce, and the swap. Close the window, or run `Remove-Item Env:KOVO_TRANSPORT`, to go back to
   Nym.

7. The x402 payment is settled on chain too, through the deployed `KovoX402Settlement` at
   `0x28c7486AcbfA3a555f183A5E5a74Cc4D3F7EdaAA` (the default). So `npm run kovo -- demo --live-tx` prints
   four links: the top-up (0.002 tBNB), the announce, the payment, and the swap. To use your own
   contract instead, deploy it (a gas estimate first, then the deployment, about 0.00003 tBNB of
   gas) and put the `KOVO_X402_SETTLEMENT_ADDRESS=0x…` line it prints into `.env`:

   ```powershell
   npm run kovo -- deploy-x402
   ```
   ```powershell
   npm run kovo -- deploy-x402 --live-tx
   ```

To run it through live Nym instead, start the Nym client and the public seller as for the
[live Nym run](#live-nym-run). A Nym exit cannot reach a seller on your own PC.

## Linux and macOS

Run the client directly with `bash scripts/start-nym.sh` (options: `--provider`, `--reinit`,
`--port`, `--id`), then check it with `npx tsx scripts/check-nym.ts`.
