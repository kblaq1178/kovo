<#
.SYNOPSIS
  Windows: runs the official Nym SOCKS5 client inside WSL2 for Kovo, listening on 127.0.0.1:1080.

.DESCRIPTION
  Kovo runs in PowerShell; nym-socks5-client (a Linux binary) runs in WSL2. WSL2 forwards
  127.0.0.1:1080 to Windows, so Kovo uses socks5h://127.0.0.1:1080 unchanged.
  This script:
    1. checks that WSL is installed and that nym-socks5-client is on PATH inside WSL,
    2. on the first run (or -Reinit) picks a current provider from Harbourmaster on the Windows
       side, using Kovo's own scripts/nym-provider.ts,
    3. on later runs re-checks that the saved provider is still current,
    4. starts scripts/start-nym.sh inside WSL in the foreground (Ctrl+C to stop).
  Works in Windows PowerShell 5.1 and PowerShell 7. Run from the repository root after npm install.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\start-nym-wsl.ps1
#>
param(
  [string]$Provider = "",
  [string]$Id = "kovo",
  [int]$Port = 1080,
  [string]$Distro = "",
  [switch]$Reinit
)

$ErrorActionPreference = "Stop"
if ($Id -notmatch '^[A-Za-z0-9_-]+$') { Write-Host "-Id may only contain letters, digits, _ and -." -ForegroundColor Red; exit 1 }
$RepoRoot = Split-Path -Parent $PSScriptRoot

function Invoke-Wsl {
  param([string[]]$WslArgs)
  $all = @()
  if ($Distro) { $all += @("-d", $Distro) }
  # -e runs the command directly (no Linux shell re-parsing of the Windows command line).
  # Nothing passed here contains double quotes, which Windows PowerShell 5.1 does not escape.
  $all += @("-e")
  $all += $WslArgs
  & wsl.exe @all
}

if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) {
  Write-Host "WSL is not installed. In an administrator PowerShell run: wsl --install -d Ubuntu" -ForegroundColor Red
  exit 1
}

Invoke-Wsl @("sh", "-c", "command -v nym-socks5-client >/dev/null")
if ($LASTEXITCODE -ne 0) {
  Write-Host "nym-socks5-client is not on PATH inside WSL. See docs/windows.md, 'Install the Nym client in WSL2'." -ForegroundColor Red
  exit 1
}

$configRel = ".nym/socks5-clients/$Id/config/config.toml"
$configPath = "`$HOME/$configRel"
Invoke-Wsl @("sh", "-c", "test -f $configPath")
$initialized = ($LASTEXITCODE -eq 0)

Push-Location $RepoRoot
try {
  if ($Reinit -or -not $initialized) {
    if (-not $Provider) {
      Write-Host "Finding a current Network Requester provider through Harbourmaster..."
      $Provider = (& npx --yes tsx scripts/nym-provider.ts) | Select-Object -Last 1
      if ($LASTEXITCODE -ne 0 -or -not $Provider) {
        Write-Host "Could not pick a provider. Pass one with -Provider <address>." -ForegroundColor Red
        exit 1
      }
    }
  } else {
    $line = (Invoke-Wsl @("sh", "-c", "grep -m 1 provider_mix_address $configPath")) | Select-Object -First 1
    $saved = ""
    if ($line -match "provider_mix_address\s*=\s*'([^']+)'") { $saved = $Matches[1] }
    if ($saved) {
      & npx --yes tsx scripts/nym-provider.ts --check $saved
      if ($LASTEXITCODE -eq 2) {
        Write-Host "The saved provider is no longer current. Run again with -Reinit to pick a new one." -ForegroundColor Yellow
      }
    }
  }
} finally {
  Pop-Location
}

$wslRepo = (Invoke-Wsl @("wslpath", "-a", $RepoRoot)) | Select-Object -First 1
$shArgs = @("bash", "$wslRepo/scripts/start-nym.sh", "--skip-provider-check", "--id", $Id, "--port", "$Port")
if ($Provider) { $shArgs += @("--provider", $Provider) }
if ($Reinit) { $shArgs += @("--reinit") }

Write-Host ""
Write-Host "Starting nym-socks5-client in WSL2. Keep this window open."
Write-Host "In a second PowerShell window, check that Windows reaches it (see docs/windows.md):"
Write-Host "  npx tsx scripts/check-nym.ts"
Write-Host ""
Invoke-Wsl $shArgs
exit $LASTEXITCODE
