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

## Start the Nym client

1. Get `nym-socks5-client` version 1.1.91 (release `nym-binaries-v2026.24-kyoto`):
   https://github.com/nymtech/nym/releases/tag/nym-binaries-v2026.24-kyoto
   Put it on your `PATH`, or point Kovo's script at it:

   ```powershell
   $env:NYM_SOCKS5_CLIENT = "C:\path\to\nym-socks5-client.exe"
   ```

   > As of this milestone, the release publishes a Linux `nym-socks5-client` binary; a Windows
   > `.exe` was not found under the usual names. If there is no Windows build, run the client in
   > WSL2 (Ubuntu) with `bash scripts/start-nym.sh`. WSL2 forwards `127.0.0.1:1080` to Windows by
   > default, so Kovo in PowerShell can still use `socks5h://127.0.0.1:1080`.

2. Start it. The first run picks a current Network Requester provider from Nym's Harbourmaster
   (`https://mainnet-node-status-api.nymtech.cc/v2/services`) and initializes the client once:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\start-nym.ps1
   ```

   Later runs re-check that the saved provider is still current. To pick a new one:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\start-nym.ps1 -Reinit
   ```

   To use a provider you chose yourself:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\start-nym.ps1 -Provider "<address>"
   ```

   Do not copy provider addresses from older Nym documentation examples; they are stale.

3. Leave that window open. In a second PowerShell window, confirm live Nym. The two IPs must
   differ. (Use `curl.exe`, not `curl`, which is an alias for `Invoke-WebRequest` in 5.1.)

   ```powershell
   curl.exe https://api.ipify.org?format=json
   ```
   ```powershell
   curl.exe --socks5-hostname 127.0.0.1:1080 https://api.ipify.org?format=json
   ```

The client's files live in `%USERPROFILE%\.nym\socks5-clients\kovo` (or under `NYM_HOME_DIR`).
