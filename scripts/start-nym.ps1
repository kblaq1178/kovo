<#
.SYNOPSIS
  Starts the official Nym SOCKS5 client for Kovo on 127.0.0.1:1080.

.DESCRIPTION
  1. Checks that nym-socks5-client is installed (PATH, or $env:NYM_SOCKS5_CLIENT).
  2. On first run, picks a current Network Requester provider from Harbourmaster
     (or uses -Provider) and initializes the client once.
  3. On later runs, re-checks that the saved provider is still current and warns if not.
  4. Runs the client in the foreground. Stop it with Ctrl+C.
  Works in Windows PowerShell 5.1 and PowerShell 7. Run from the repository root.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\start-nym.ps1
.EXAMPLE
  .\scripts\start-nym.ps1 -Reinit
#>
param(
  [string]$Provider = "",
  [string]$Id = "kovo",
  [int]$Port = 1080,
  [switch]$Reinit
)

$ErrorActionPreference = "Stop"
$ExpectedVersion = "1.1.91"
$ReleaseUrl = "https://github.com/nymtech/nym/releases/tag/nym-binaries-v2026.24-kyoto"

# 1. Find the client
$Client = $env:NYM_SOCKS5_CLIENT
if (-not $Client) {
  $cmd = Get-Command nym-socks5-client -ErrorAction SilentlyContinue
  if ($cmd) { $Client = $cmd.Source }
}
if (-not $Client -or -not (Test-Path $Client)) {
  Write-Host "nym-socks5-client was not found." -ForegroundColor Red
  Write-Host "Install version $ExpectedVersion from $ReleaseUrl and put it on PATH,"
  Write-Host "or set `$env:NYM_SOCKS5_CLIENT to its full path. See docs/windows.md."
  exit 1
}

$versionText = (& $Client --no-banner --version) -join "`n"
if ($versionText -notmatch [regex]::Escape($ExpectedVersion)) {
  Write-Host "Warning: expected nym-socks5-client $ExpectedVersion; found:" -ForegroundColor Yellow
  Write-Host $versionText
}

# 2. Initialize once
$NymHome = $env:NYM_HOME_DIR
if (-not $NymHome) { $NymHome = $HOME }
$ConfigFile = Join-Path $NymHome (Join-Path ".nym" (Join-Path "socks5-clients" (Join-Path $Id (Join-Path "config" "config.toml"))))
$RepoRoot = Split-Path -Parent $PSScriptRoot

if ($Reinit -or -not (Test-Path $ConfigFile)) {
  if (-not $Provider) {
    Write-Host "Finding a current Network Requester provider through Harbourmaster..."
    Push-Location $RepoRoot
    try { $Provider = (& npx --yes tsx scripts/nym-provider.ts) | Select-Object -Last 1 } finally { Pop-Location }
    if ($LASTEXITCODE -ne 0 -or -not $Provider) {
      Write-Host "Could not pick a provider. Pass one with -Provider <address>." -ForegroundColor Red
      exit 1
    }
  }
  $initArgs = @("--no-banner", "init", "--id", $Id, "--provider", $Provider, "--host", "127.0.0.1", "--port", "$Port")
  if ($Reinit -and (Test-Path $ConfigFile)) {
    Write-Host "Re-initializing client '$Id' with a new provider."
    Remove-Item -Recurse -Force (Join-Path $NymHome (Join-Path ".nym" (Join-Path "socks5-clients" $Id)))
  }
  & $Client @initArgs
  if ($LASTEXITCODE -ne 0) { Write-Host "nym-socks5-client init failed." -ForegroundColor Red; exit 1 }
} else {
  # 3. Re-check the saved provider
  $line = Select-String -Path $ConfigFile -Pattern "^\s*provider_mix_address\s*=\s*'([^']+)'" | Select-Object -First 1
  if ($line) {
    $saved = $line.Matches[0].Groups[1].Value
    Push-Location $RepoRoot
    try { & npx --yes tsx scripts/nym-provider.ts --check $saved } finally { Pop-Location }
    if ($LASTEXITCODE -eq 2) {
      Write-Host "The saved provider is no longer current. Run again with -Reinit to pick a new one." -ForegroundColor Yellow
    }
  }
}

# 4. Run
Write-Host ""
Write-Host "Starting nym-socks5-client on socks5h://127.0.0.1:$Port (Ctrl+C to stop)."
Write-Host "In another window, confirm live Nym (the two IPs must differ):"
Write-Host "  curl.exe https://api.ipify.org?format=json"
Write-Host "  curl.exe --socks5-hostname 127.0.0.1:$Port https://api.ipify.org?format=json"
Write-Host ""
& $Client --no-banner run --id $Id --host 127.0.0.1 --port $Port
exit $LASTEXITCODE
