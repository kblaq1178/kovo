<#
.SYNOPSIS
  Runs Kovo's own three flows through live Nym and saves the proof report in reports\live-nym\.

.DESCRIPTION
  Run this only after the approved steps in docs/live-nym-verification.md:
    window 1: the Nym client in WSL2      (scripts\start-nym-wsl.ps1)
    window 2: the demo seller + simulator (npm run kovo -- serve-demo --trust-proxy)
    window 3: a temporary HTTPS tunnel to 127.0.0.1:8790 only
  This script starts nothing itself. It checks, in order, and stops at the first problem:
    1. the tunnel URL is HTTPS and public,
    2. the tunnel reaches the demo seller (HTTP 402),
    3. live Nym is proven (exit IP differs from the direct IP),
  then runs the proof with KOVO_REQUIRE_LIVE_NYM=1 and masks your own IP in the saved files.
  Works in Windows PowerShell 5.1 and PowerShell 7. Run from the repository root.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\live-nym-run.ps1 -TunnelUrl https://example.trycloudflare.com
#>
param(
  [Parameter(Mandatory = $true)][string]$TunnelUrl,
  [int]$Samples = 5,
  [string]$TestnetRpcUrl = "",
  # Real BSC Testnet transactions: the headline demo, then the proof, each with --live-tx.
  [switch]$LiveTx,
  # Where the report goes. Default: reports\live-nym, or reports\live-nym-settlement with -LiveTx.
  [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

# Before the proof starts: nothing has been sent through Kovo and nothing has been written.
function Stop-Run([string]$Message) {
  Write-Host $Message -ForegroundColor Red
  Write-Host "The live run was not started and no report was written. Fix the problem and run this script again."
  exit 1
}

# 1. The tunnel URL must be public HTTPS (a Nym exit cannot reach this computer's loopback).
$TunnelUrl = $TunnelUrl.TrimEnd("/")
try { $u = [System.Uri]$TunnelUrl } catch { Stop-Run "Not a valid URL: $TunnelUrl" }
if ($u.Scheme -ne "https") { Stop-Run "The tunnel URL must start with https://" }
if ($u.Host -match '^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|\[?::1)') { Stop-Run "The tunnel URL must be a public address, not $($u.Host)" }

# 2. The tunnel must reach the demo seller, which answers an unpaid request with HTTP 402, and the
#    seller must be configured to trust the tunnel's forwarding headers (serve-demo --trust-proxy).
Write-Host "Checking the tunnel reaches the demo seller..."
$status = 0
$body = ""
try {
  $r = Invoke-WebRequest -Uri "$TunnelUrl/api/v1/alpha" -UseBasicParsing -TimeoutSec 30
  $status = [int]$r.StatusCode
  $body = $r.Content
} catch {
  if (-not $_.Exception.Response) { Stop-Run "The tunnel did not answer: $($_.Exception.Message)" }
  $status = [int]$_.Exception.Response.StatusCode
  if ($_.ErrorDetails -and $_.ErrorDetails.Message) {
    $body = $_.ErrorDetails.Message                      # PowerShell 7
  } else {
    try {                                                # Windows PowerShell 5.1
      $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
      $body = $reader.ReadToEnd()
    } catch { $body = "" }
  }
}
if ($status -ne 402) { Stop-Run "Expected HTTP 402 from $TunnelUrl/api/v1/alpha, got $status. Is 'npm run kovo -- serve-demo --trust-proxy' running, and does the tunnel point at 127.0.0.1:8790?" }
$forwarded = ""
try { $forwarded = ($body | ConvertFrom-Json).forwardedHeaders } catch { $forwarded = "" }
if ($forwarded -ne "trusted") { Stop-Run "The demo seller does not trust the tunnel's forwarding headers. Restart it with: npm run kovo -- serve-demo --trust-proxy" }
Write-Host "  Tunnel OK (HTTP 402 payment challenge; seller configured to run behind the tunnel)."

if ($LiveTx) {
  # The seller must offer on-chain settlement, or the payment would stay signed only.
  $settlement = ""
  try { $settlement = ($body | ConvertFrom-Json).challenge.onchain.settlementContract } catch { $settlement = "" }
  if (-not $settlement) { Stop-Run "The demo seller offers no on-chain settlement. Restart it (npm run kovo -- serve-demo --trust-proxy) with KOVO_X402_SETTLEMENT_ADDRESS not set to none." }
  Write-Host "  The seller offers on-chain settlement through $settlement."
  if (-not $OutDir) { $OutDir = "reports\live-nym-settlement" }
  $target = $OutDir
  if (-not [System.IO.Path]::IsPathRooted($target)) { $target = Join-Path (Get-Location) $target }
  $resolved = [System.IO.Path]::GetFullPath($target).TrimEnd('\', '/')
  if ($resolved -match '[\\/]reports[\\/]live-nym$') { Stop-Run "With -LiveTx, use a new folder (for example reports\live-nym-settlement), not reports\live-nym." }
}

# Settings for this window only.
$env:KOVO_TRANSPORT = "nym"
$env:KOVO_REQUIRE_LIVE_NYM = "1"
$env:KOVO_ALPHA_URL = "$TunnelUrl/api/v1/alpha"
$env:KOVO_BEP322_URL = "$TunnelUrl/api/v1/bep322"
if ($TestnetRpcUrl) { $env:BSC_TESTNET_RPC_URL = $TestnetRpcUrl }

# 3. Live Nym must be proven before anything is sent.
Write-Host ""
Write-Host "Checking live Nym (this can take about 30 seconds)..."
& npx tsx scripts/check-nym.ts
if ($LASTEXITCODE -ne 0) { Stop-Run "Live Nym is not proven. See docs/windows.md, 'Check that Windows reaches the proxy'." }

Write-Host ""
if ($LiveTx) {
  Write-Host "This sends REAL transactions on BSC Testnet from the testnet sponsor: the demo, then $Samples proof runs,"
  Write-Host "each mining 4 transactions (top-up, announce, payment, swap), about 0.0021 tBNB per run."
  $answer = Read-Host "Live Nym is proven. Start the live run now? Type yes to continue"
} else {
  $answer = Read-Host "Live Nym is proven. Start the live run now ($Samples runs per mode, several minutes)? Type yes to continue"
}
if ($answer -ne "yes") { Write-Host "Cancelled. Nothing was sent."; exit 0 }

# 4. The proof: a preflight of every destination, then three flows without and with Kovo in every
#    sample, the lost-connection test, and the four-part report.
if ($LiveTx) {
  # The headline demo first: all three flows over live Nym, with the 4 transactions.
  Write-Host ""
  Write-Host "Running the live demo over Nym..."
  & npm run kovo --silent -- demo --live-tx
  if ($LASTEXITCODE -ne 0) {
    Write-Host "The live demo did not complete (see above). The proof was not started." -ForegroundColor Red
    exit $LASTEXITCODE
  }
}
$proofArgs = @("run", "proof", "--silent", "--", "--samples", "$Samples", "--redact-direct-ip")
if ($LiveTx) { $proofArgs += "--live-tx" }
if ($OutDir) { $proofArgs += @("--out", $OutDir) }
& npm @proofArgs
$code = $LASTEXITCODE
if ($code -eq 1) {
  Write-Host "The proof stopped before the long run (see the preflight lines above). No report was written." -ForegroundColor Red
  exit 1
}
if ($code -ne 0) {
  $where = "reports\live-nym\"
  if ($OutDir) { $where = $OutDir }
  Write-Host "The report was not accepted (see the checks above). Nothing was written to $where." -ForegroundColor Red
  Write-Host "If a rejected copy was kept, it is in reports\tmp\rejected\ (ignored by git). Do not commit it."
  exit $code
}

Write-Host ""
Write-Host "Done. Next:" -ForegroundColor Green
Write-Host "  1. Stop the tunnel (Ctrl+C in its window), then serve-demo, then the Nym client."
$saved = "reports\live-nym\"
if ($OutDir) { $saved = $OutDir }
Write-Host "  2. Read the new files in $saved before committing them."
