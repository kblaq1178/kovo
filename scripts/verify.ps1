# Kovo end-to-end verification against the acceptance criteria (KOVO.md section 12).
# Windows PowerShell 5.1 or PowerShell 7, from the Kovo folder:
#
#   powershell -ExecutionPolicy Bypass -File .\scripts\verify.ps1
#
# It needs no Nym client: the website and CLI run with the labelled Local Mixnet Proxy Harness,
# Kovo with the default transport is checked to stop every request when Nym is not running, and
# criterion 4 (live Nym) is checked against the saved live report in reports\live-nym\.
# Nothing is pushed, deployed, published or broadcast. Logs go to reports\tmp\verify\ (ignored by
# git). No private key is ever printed: the secret check reports counts only.
param(
  [int]$Port = 3100,
  [int]$ProxyPort = 8787,
  [int]$SellerPort = 8790,
  [switch]$SkipInstall
)

$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8
# No color codes in captured output: on Windows, Node color libraries turn colors on even when
# output is piped, which breaks matching lines such as "Tests  152 passed".
$env:NO_COLOR = '1'
$env:FORCE_COLOR = ''
$ansi = [string][char]27 + '\[[0-9;]*[A-Za-z]'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$onWindows = $env:OS -eq 'Windows_NT'
$logDir = Join-Path (Join-Path (Join-Path $root 'reports') 'tmp') 'verify'
if (Test-Path $logDir) { Remove-Item -Recurse -Force $logDir }
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$script:results = New-Object System.Collections.ArrayList
function Check([string]$Criterion, [string]$Name, [bool]$Pass, [string]$Detail) {
  [void]$script:results.Add([pscustomobject]@{ criterion = $Criterion; check = $Name; pass = $Pass; detail = $Detail })
  if ($Pass) { $mark = 'pass' } else { $mark = 'FAIL' }
  if ($Pass) { $color = 'Green' } else { $color = 'Red' }
  Write-Host ("  {0}  [{1}] {2}: {3}" -f $mark, $Criterion, $Name, $Detail) -ForegroundColor $color
}
function Save([string]$Name, [string]$Text) { [IO.File]::WriteAllText((Join-Path $logDir $Name), $Text) }

# Runs a command; returns its exit code and output (stdout and stderr), and keeps a log.
function Run([string]$Label, [string]$Exe, [string[]]$CmdArgs) {
  $out = & $Exe @CmdArgs 2>&1 | ForEach-Object { "$_" }
  $code = $LASTEXITCODE
  $text = ($out -join "`n") -replace $ansi, ''
  Save "$Label.log" $text
  return [pscustomobject]@{ Code = $code; Text = $text }
}
# Runs a command that prints JSON on stdout; returns the parsed object (or $null).
function RunJson([string]$Label, [string[]]$CmdArgs) {
  $errFile = Join-Path $logDir "$Label.err.log"
  $out = & node @CmdArgs 2> $errFile
  $script:lastCode = $LASTEXITCODE
  $text = $out -join "`n"
  Save "$Label.json" $text
  try { return $text | ConvertFrom-Json } catch { return $null }
}
function StartBg([string]$Label, [string[]]$CmdArgs) {
  return Start-Process -FilePath 'node' -ArgumentList $CmdArgs -WorkingDirectory $root -PassThru -NoNewWindow `
    -RedirectStandardOutput (Join-Path $logDir "$Label.out.log") -RedirectStandardError (Join-Path $logDir "$Label.err.log")
}
function StopBg($Proc) {
  if ($null -eq $Proc) { return }
  if ($onWindows) { & taskkill /T /F /PID $Proc.Id 2>&1 | Out-Null } else { Stop-Process -Id $Proc.Id -Force -ErrorAction SilentlyContinue }
}
function WaitHttp([string]$Url, [int]$Seconds) {
  for ($i = 0; $i -lt $Seconds * 2; $i++) {
    try { Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 5 | Out-Null; return $true }
    catch { if ($_.Exception.Response) { return $true } }
    Start-Sleep -Milliseconds 500
  }
  return $false
}
function Api([string]$Method, [string]$Path, $Body) {
  $uri = "http://127.0.0.1:$Port$Path"
  if ($null -eq $Body) { return Invoke-RestMethod -Method $Method -Uri $uri -TimeoutSec 600 }
  return Invoke-RestMethod -Method $Method -Uri $uri -TimeoutSec 600 -ContentType 'application/json' -Body ($Body | ConvertTo-Json -Compress)
}
function Get-Text([string]$Path) {
  return (Invoke-WebRequest -Uri "http://127.0.0.1:$Port$Path" -UseBasicParsing -TimeoutSec 60).Content
}
# The four official report parts, present and in the official order.
function FourParts([string]$Md) {
  $names = @('## Part 1.', '## Part 2.', '## Part 3.', '## Part 4.')
  $last = -1
  foreach ($n in $names) {
    $i = $Md.IndexOf($n)
    if ($i -le $last) { return $false }
    $last = $i
  }
  return $true
}
function JsonParts($R) {
  $keys = @($R.PSObject.Properties.Name | Where-Object { $_ -like 'part*' })
  return ($keys -join ',') -eq 'part1_outboundFlows,part2_sourceIp,part3_bypassPrevention,part4_latency'
}
function KillSwitchOk($K) { return ($K.refusedCount -eq 3) -and ($K.flowCount -eq 3) -and ($K.directFallbacks -eq 0) -and $K.passed }

Write-Host 'Kovo end-to-end verification (KOVO.md section 12)' -ForegroundColor Cyan
Write-Host ("PowerShell {0}, Node.js {1}, {2}" -f $PSVersionTable.PSVersion, (& node --version), [Environment]::OSVersion.VersionString)

# --- Criterion 1: install, typecheck, tests, build; CI runs the same --------------------------
Write-Host "`n1. Install, typecheck, tests, build" -ForegroundColor Cyan
$nodeVersion = (& node --version)
$nodeMajor = 0
[void][int]::TryParse((($nodeVersion -replace '^v', '') -split '\.')[0], [ref]$nodeMajor)
Check '1' 'Node.js 22 or newer' ($nodeMajor -ge 22) $nodeVersion
if (-not $SkipInstall) {
  $r = Run 'npm-ci' 'npm' @('ci', '--no-audit', '--no-fund')
  Check '1' 'npm ci' ($r.Code -eq 0) "exit $($r.Code)"
}
$r = Run 'typecheck' 'npm' @('run', 'typecheck')
Check '1' 'npm run typecheck' ($r.Code -eq 0) "exit $($r.Code)"
$r = Run 'test' 'npm' @('test')
$m = [regex]::Match($r.Text, 'Tests\s+(\d+) passed(?: \((\d+)\))?')
$failedTests = [regex]::Match($r.Text, 'Tests\s+(\d+) failed')
if ($m.Success) { $detail = ($m.Value -replace '\s+', ' ') } else { $detail = 'no test summary found' }
if ($failedTests.Success) { $detail = ($failedTests.Value -replace '\s+', ' ') + '; ' + $detail }
if ($r.Code -ne 0) { $detail += "; exit $($r.Code) (see test.log)" }
Check '1' 'npm test' (($r.Code -eq 0) -and $m.Success -and (-not $failedTests.Success)) $detail
$r = Run 'build' 'npm' @('run', 'build')
Check '1' 'npm run build' ($r.Code -eq 0) "exit $($r.Code)"
$ci = Get-Content -Raw (Join-Path (Join-Path (Join-Path $root '.github') 'workflows') 'ci.yml')
$ciOk = ($ci -match 'windows-latest') -and ($ci -match 'node-version: 22') -and ($ci -match 'npm ci') -and ($ci -match 'npm run typecheck') -and ($ci -match 'npm test') -and ($ci -match 'npm run build')
Check '1' 'CI runs the same checks (Ubuntu and Windows, Node 22)' $ciOk '.github/workflows/ci.yml'

# Settings for the rest: the labelled harness, and the website as the seller and simulator.
$env:KOVO_TRANSPORT = 'harness'
$env:KOVO_REQUIRE_LIVE_NYM = ''
$env:KOVO_BASE_URL = "http://127.0.0.1:$Port"
$env:KOVO_PROXY_URL = "http://127.0.0.1:$ProxyPort"
$env:NEXT_TELEMETRY_DISABLED = '1'

# --- Website, harness mode --------------------------------------------------------------------
Write-Host "`n2-3, 5-7, 9. Website (Local Mixnet Proxy Harness)" -ForegroundColor Cyan
$site = StartBg 'website' @('node_modules/next/dist/bin/next', 'start', '-p', "$Port", '-H', '127.0.0.1')
try {
  if (-not (WaitHttp "http://127.0.0.1:$Port/api/status" 60)) { Check '9' 'Website starts' $false "no answer on port $Port (see website.err.log)" }
  else {
    $st = Api 'GET' '/api/status?refresh=1' $null
    Check '5' 'Website transport label' (($st.label -eq 'Local Mixnet Proxy Harness') -and (-not $st.claimsNymExit)) "$($st.label); claims a Nym exit: $($st.claimsNymExit)"

    $d = Api 'POST' '/api/demo' @{ mode = 'both' }
    Save 'website-demo.json' ($d | ConvertTo-Json -Depth 12)
    $dir = $d.direct; $kv = $d.kovo
    Check '2' 'Website, without Kovo: three tasks complete' ($dir.ok.paidData -and $dir.ok.rpc -and $dir.ok.swap) 'paid data, chain reads, trade'
    Check '2' 'Website, without Kovo: payer and signer are the identity' (($dir.seller.payer -eq $d.identity) -and ($dir.swapSigner -eq $d.identity)) "identity $($d.identity)"
    Check '2' 'Website, without Kovo: seller sees resource_url, description, reason' ([bool]$dir.seller.resourceUrl -and [bool]$dir.seller.description -and [bool]$dir.seller.reason) 'all three received'
    Check '3' 'Website, with Kovo: three tasks complete' ($kv.ok.paidData -and $kv.ok.rpc -and $kv.ok.swap) 'paid data, chain reads, trade'
    $stealthOk = ($d.session.verification.recoveredKeyMatches -and $d.session.verification.viewTagMatches -and ($d.session.announcement.schemeId -eq 1))
    Check '3' 'Website, with Kovo: fresh ERC-5564 spending wallet, not the identity' (($kv.wallet -ne $d.identity) -and ($kv.seller.payer -eq $kv.wallet) -and ($kv.swapSigner -eq $kv.wallet) -and $stealthOk) "spending $($kv.wallet); scheme 1, key recovery and view tag verified: $stealthOk"
    Check '3' 'Website, with Kovo: seller sees no resource_url, description, reason' ((-not $kv.seller.resourceUrl) -and (-not $kv.seller.description) -and (-not $kv.seller.reason) -and (@($kv.seller.headers).Count -eq 0)) 'none received; no identifying headers'
    $d2 = Api 'POST' '/api/demo' @{ mode = 'both' }
    Check '3' 'Website: each run gets a new spending wallet' ($d2.kovo.wallet -ne $kv.wallet) 'two runs, two addresses'
    $dm = Api 'POST' '/api/demo' @{ mode = 'direct' }
    $km = Api 'POST' '/api/demo' @{ mode = 'kovo' }
    Check '9' 'Website demo: each mode on its own' ([bool]$dm -and [bool]$km) 'mode "direct" and mode "kovo" answered'

    $ks = Api 'POST' '/api/lost-connection' $null
    Check '6' 'Website lost-connection test' (KillSwitchOk $ks) $ks.summary

    $job = Api 'POST' '/api/report' @{ samples = 1 }
    $done = $null
    for ($i = 0; $i -lt 300; $i++) {
      $v = Api 'GET' "/api/report?job=$($job.id)" $null
      if ($v.status -ne 'running') { $done = $v; break }
      Start-Sleep -Seconds 1
    }
    $ok = ($null -ne $done) -and ($done.status -eq 'done')
    Check '7' 'Website report (background job)' $ok "job $($job.id): $($done.status)"
    if ($ok) {
      $md = Get-Text "/api/report?job=$($job.id)&format=md"
      $js = Get-Text "/api/report?job=$($job.id)&format=json"
      Save 'website-report.md' $md; Save 'website-report.json' $js
      $rj = $js | ConvertFrom-Json
      Check '7' 'Website report download: four parts in order (Markdown and JSON)' ((FourParts $md) -and (JsonParts $rj)) 'Part 1 to Part 4'
      Check '5' 'Website report: harness label, no Nym exit claimed' (($rj.transport.label -eq 'Local Mixnet Proxy Harness') -and (-not $rj.transport.claimsNymExit) -and (-not $rj.part2_sourceIp.ipIsolationClaimed)) $rj.transport.label
      Check '6' 'Website report: lost-connection result' (KillSwitchOk $rj.part3_bypassPrevention.killSwitch) $rj.part3_bypassPrevention.killSwitch.summary
    }

    # --- CLI, SDK example, local proxy example (the website is their seller and simulator) ----
    Write-Host "`n8. CLI commands, SDK example agent, local proxy and its example agent" -ForegroundColor Cyan
    $s = RunJson 'cli-status' @('bin/kovo.mjs', 'status', '--json')
    Check '8' 'kovo status' (($script:lastCode -eq 0) -and ($s.label -eq 'Local Mixnet Proxy Harness')) "$($s.label)"
    $w = RunJson 'cli-stealth' @('bin/kovo.mjs', 'stealth', '--json')
    $wText = Get-Content -Raw (Join-Path $logDir 'cli-stealth.json')
    Check '8' 'kovo stealth (no key printed)' (($script:lastCode -eq 0) -and [bool]$w.spendingAddress -and ($wText -notmatch '(?i)private')) "spending $($w.spendingAddress)"
    $id = RunJson 'cli-identity' @('bin/kovo.mjs', 'identity', '--json')
    Check '8' 'kovo identity' (($script:lastCode -eq 0) -and [bool]$id) 'identity checked separately from spending runs'
    $run = RunJson 'cli-run' @('bin/kovo.mjs', 'run', '--json')
    $c = $run.comparison
    if ($null -ne $c) {
      $cd = $c.direct.outcomes; $ck = $c.kovo.outcomes
      $allOk = $cd.'paid-data'.ok -and $cd.rpc.ok -and $cd.swap.ok -and $ck.'paid-data'.ok -and $ck.rpc.ok -and $ck.swap.ok
      Check '8' 'kovo run: three tasks both ways' (($script:lastCode -eq 0) -and $allOk) 'without and with Kovo'
      $seenD = $cd.'paid-data'.data.sellerObserved; $seenK = $ck.'paid-data'.data.sellerObserved
      Check '2' 'CLI, without Kovo: identity pays and signs; seller sees the details' (($cd.'paid-data'.data.receipt.payer -eq $c.direct.walletUsed) -and ($cd.swap.data.signedTx.recoveredSigner -eq $c.direct.walletUsed) -and [bool]$seenD.resourceUrl -and [bool]$seenD.description -and [bool]$seenD.reason) "payer $($c.direct.walletUsed)"
      Check '3' 'CLI, with Kovo: spending wallet pays and signs; seller sees none' (($c.kovo.walletUsed -ne $c.direct.walletUsed) -and ($ck.'paid-data'.data.receipt.payer -eq $c.kovo.walletUsed) -and ($ck.swap.data.signedTx.recoveredSigner -eq $c.kovo.walletUsed) -and (-not $seenK.resourceUrl) -and (-not $seenK.description) -and (-not $seenK.reason)) "payer $($c.kovo.walletUsed)"
    } else { Check '8' 'kovo run' $false "no JSON (exit $script:lastCode; see cli-run.err.log)" }
    Check '6' 'CLI lost-connection test' (KillSwitchOk $run.lostConnectionTest) $run.lostConnectionTest.summary

    $proofDir = Join-Path $logDir 'proof'
    $r = Run 'cli-proof' 'npm' @('run', 'proof', '--silent', '--', '--samples', '1', '--out', $proofDir)
    $pmd = Get-ChildItem -Path $proofDir -Filter '*.md' -ErrorAction SilentlyContinue | Select-Object -First 1
    $pjs = Get-ChildItem -Path $proofDir -Filter '*.json' -ErrorAction SilentlyContinue | Select-Object -First 1
    if (($r.Code -eq 0) -and $pmd -and $pjs) {
      $pr = Get-Content -Raw $pjs.FullName | ConvertFrom-Json
      Check '7' 'npm run proof: four parts in order (Markdown and JSON)' ((FourParts (Get-Content -Raw $pmd.FullName)) -and (JsonParts $pr)) $pmd.Name
      Check '5' 'npm run proof: harness label, no Nym exit claimed' (($pr.transport.label -eq 'Local Mixnet Proxy Harness') -and (-not $pr.part2_sourceIp.ipIsolationClaimed)) $pr.transport.label
      Check '6' 'npm run proof: lost-connection result' (KillSwitchOk $pr.part3_bypassPrevention.killSwitch) $pr.part3_bypassPrevention.killSwitch.summary
    } else { Check '7' 'npm run proof' $false "exit $($r.Code) (see cli-proof.log)" }

    $r = Run 'example-sdk' 'npm' @('run', 'example', '--silent')
    Check '8' 'SDK example agent (npm run example)' (($r.Code -eq 0) -and ($r.Text -match 'Paid data: received') -and ($r.Text -match 'Trade: simulated, signed and accepted')) "exit $($r.Code)"

    $proxy = StartBg 'proxy' @('bin/kovo.mjs', 'proxy', '--port', "$ProxyPort")
    try {
      if (WaitHttp "http://127.0.0.1:$ProxyPort/" 30) {
        $r = Run 'example-proxy' 'npm' @('run', 'example:proxy', '--silent')
        Check '8' 'Local proxy and its example agent (npm run example:proxy)' ($r.Code -eq 0) "exit $($r.Code); proxy on 127.0.0.1:$ProxyPort"
      } else { Check '8' 'kovo proxy' $false "no answer on port $ProxyPort (see proxy.err.log)" }
    } finally { StopBg $proxy }

    $seller = StartBg 'serve-demo' @('bin/kovo.mjs', 'serve-demo', '--port', "$SellerPort")
    try {
      $code = 0
      if (WaitHttp "http://127.0.0.1:$SellerPort/api/v1/alpha" 30) {
        try { Invoke-WebRequest -Uri "http://127.0.0.1:$SellerPort/api/v1/alpha" -UseBasicParsing -TimeoutSec 10 | Out-Null; $code = 200 }
        catch { if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode } }
      }
      Check '8' 'kovo serve-demo (seller answers HTTP 402)' ($code -eq 402) "HTTP $code"
    } finally { StopBg $seller }
  }
} finally { StopBg $site }

# --- Default transport without Nym: every request stopped -----------------------------------
Write-Host "`n5-6. Default transport (nym) with no Nym client: fail closed" -ForegroundColor Cyan
$env:KOVO_TRANSPORT = 'nym'
$env:NYM_SOCKS5_URL = 'socks5h://127.0.0.1:1'
$s = RunJson 'nym-down-status' @('bin/kovo.mjs', 'status', '--json')
Check '5' 'No Nym: not labelled live, no exit claimed' ((-not $s.usable) -and (-not $s.claimsNymExit) -and ($s.state -ne 'live-nym')) "$($s.label)"
$run = RunJson 'nym-down-run' @('bin/kovo.mjs', 'run', '--json')
$k = $run.comparison.kovo
$stopped = $false
if ($null -ne $k) {
  $o = $k.outcomes
  $stopped = $o.'paid-data'.refused -and $o.rpc.refused -and $o.swap.refused -and (-not ($o.'paid-data'.ok -or $o.rpc.ok -or $o.swap.ok)) -and ($o.'paid-data'.errorName -eq 'KovoFailClosedError')
}
Check '6' 'No Nym: every Kovo task stopped (KovoFailClosedError)' $stopped 'paid data, chain reads, trade refused'
Check '6' 'No Nym: lost-connection test' (KillSwitchOk $run.lostConnectionTest) $run.lostConnectionTest.summary
$env:KOVO_TRANSPORT = 'harness'
Remove-Item Env:NYM_SOCKS5_URL

# --- Criterion 4: the saved live Nym report -----------------------------------------------------
Write-Host "`n4. Saved live Nym report" -ForegroundColor Cyan
$liveDir = Join-Path (Join-Path $root 'reports') 'live-nym'
$live = Get-ChildItem -Path $liveDir -Filter 'kovo-proof-live-nym-*.json' -ErrorAction SilentlyContinue | Sort-Object Name | Select-Object -Last 1
if ($live) {
  $L = Get-Content -Raw $live.FullName | ConvertFrom-Json
  $flowsOk = @($L.part1_outboundFlows.flows | Where-Object { $_.kovoEchoIp -and ($_.kovoEchoIp -ne $_.directEchoIp) -and $_.completed.kovo }).Count -eq 3
  $exitsOk = (@($L.part2_sourceIp.kovoAddressesSeen | Where-Object { -not $_.verifiedExit }).Count -eq 0)
  Check '4' 'Live Nym: three flows left through the Nym exit; echo IP differs' (($L.transport.state -eq 'live-nym') -and $L.part2_sourceIp.ipIsolationClaimed -and $flowsOk -and $exitsOk -and ($L.chainData.source -eq 'live')) "$($live.Name): $($L.run.samples) runs per mode"
  Check '4' 'Live Nym: all checks passed' (@($L.summary | Where-Object { $_.pass -ne $true }).Count -eq 0) "$(@($L.summary).Count) of $(@($L.summary).Count)"
  Check '6' 'Live Nym report: lost-connection result' (KillSwitchOk $L.part3_bypassPrevention.killSwitch) $L.part3_bypassPrevention.killSwitch.summary
  $md = Get-Content -Raw ($live.FullName -replace '\.json$', '.md')
  Check '7' 'Live Nym report: four parts in order (Markdown and JSON)' ((FourParts $md) -and (JsonParts $L)) 'Part 1 to Part 4'
  & git diff --quiet HEAD -- $liveDir
  Check '4' 'Saved live report unchanged since commit' ($LASTEXITCODE -eq 0) 'git diff is empty'
} else { Check '4' 'Saved live Nym report' $false 'none in reports\live-nym' }

# --- Criterion 9: copy and labels -----------------------------------------------------------------
Write-Host "`n9. Copy and labels" -ForegroundColor Cyan
$ui = Get-ChildItem -Recurse -Path (Join-Path (Join-Path $root 'src') 'app') -Include *.tsx, *.ts | Get-Content -Raw
$uiText = $ui -join "`n"
$bad = [regex]::Matches($uiText, '(?i)anonymous|untraceable|MEV protection|Nym-protected').Count
Check '9' 'Website copy avoids the banned words' ($bad -eq 0) "$bad found"
$labels = @('signed but not settled', 'dry run')   # the harness label comes from the status API, checked above
$missing = @($labels | Where-Object { $uiText.IndexOf($_, [StringComparison]::OrdinalIgnoreCase) -lt 0 })
if ($missing.Count -eq 0) { $detail = ($labels -join ', ') } else { $detail = 'missing: ' + ($missing -join ', ') }
Check '9' 'Simulated parts are labelled' ($missing.Count -eq 0) $detail

# --- Criterion 10: no private keys anywhere; .env and data\ ignored --------------------------------
Write-Host "`n10. Secrets" -ForegroundColor Cyan
& git check-ignore -q .env
$envIgnored = $LASTEXITCODE -eq 0
& git check-ignore -q data/kovo-identity.json
$dataIgnored = $LASTEXITCODE -eq 0
Check '10' '.env and data\ are gitignored' ($envIgnored -and $dataIgnored) ".env: $envIgnored; data\: $dataIgnored"
$everCommitted = @(& git log --all --format= --name-only | Where-Object { ($_ -match '^data/') -or ($_ -match '^\.env($|\.)' -and $_ -ne '.env.example') }) | Sort-Object -Unique
Check '10' 'No .env or data\ file in any commit' ($everCommitted.Count -eq 0) "$($everCommitted.Count) found"
$idFile = Join-Path (Join-Path $root 'data') 'kovo-identity.json'
if (Test-Path $idFile) {
  # The key is held in memory and in a pattern file under the ignored log folder, deleted below; never printed.
  $key = ((Get-Content -Raw $idFile | ConvertFrom-Json).privateKey -replace '^0x', '').ToLower()
  $pat = Join-Path $logDir 'pattern.tmp'
  [IO.File]::WriteAllText($pat, $key)
  $revs = @(& git rev-list --all)
  $inHistory = @(& git grep -I -i -l -F -f $pat @revs 2>$null).Count
  $inTree = @(& git grep -I -i -l -F -f $pat 2>$null).Count
  Remove-Item -Force $pat
  $scanned = Get-ChildItem -Recurse -File -Path $logDir, (Join-Path $root 'reports') -ErrorAction SilentlyContinue
  $inFiles = @($scanned | Where-Object { (Get-Content -Raw $_.FullName) -match "(?i)$key" }).Count
  $key = $null
  Check '10' 'Identity private key in no commit, tracked file, report, log or API response' (($inHistory + $inTree + $inFiles) -eq 0) "$($revs.Count) commits, $($scanned.Count) report and log files scanned; $($inHistory + $inTree + $inFiles) matches"
} else { Check '10' 'Identity private key check' $false 'no data\kovo-identity.json (the website run should have created it)' }
$keyField = '(?i)"?(private|spending|viewing)_?key"?\s*[:=]\s*"?(0x)?[0-9a-f]{64}'
$fieldHits = @(Get-ChildItem -Recurse -File -Path $logDir, (Join-Path $root 'reports') | Where-Object { (Get-Content -Raw $_.FullName) -match $keyField }).Count
# The pattern goes to git in a file: Windows PowerShell 5.1 drops the double quotes inside a
# command-line argument, which breaks the regular expression.
$fieldPat = Join-Path $logDir 'key-field-pattern.tmp'
[IO.File]::WriteAllText($fieldPat, '"?(private|spending|viewing)_?key"?[[:space:]]*[:=][[:space:]]*"?(0x)?[0-9a-f]{64}')
& git grep -q -i -E -f $fieldPat
$grepCode = $LASTEXITCODE
Remove-Item -Force $fieldPat
$fieldInTree = $grepCode -eq 0
if ($grepCode -gt 1) { Check '10' 'Key-like value search ran' $false "git grep exit $grepCode" }
Check '10' 'No key-like values in outputs or tracked files' (($fieldHits -eq 0) -and (-not $fieldInTree)) "$fieldHits in outputs; in tracked files: $fieldInTree"

# --- Criterion 11: git identity on every commit ------------------------------------------------
Write-Host "`n11. Git identity" -ForegroundColor Cyan
$expected = "AREO kehinde Ebenezer`tkblaq1178@users.noreply.github.com`tAREO kehinde Ebenezer`tkblaq1178@users.noreply.github.com"
$ids = @(& git log --all --format='%an%x09%ae%x09%cn%x09%ce' | Sort-Object -Unique)
$count = @(& git rev-list --all).Count
Check '11' 'Author and committer on every commit' (($ids.Count -eq 1) -and ($ids[0] -eq $expected)) "$count commits; $($ids.Count) distinct identity"
$trailers = @(& git log --all --format='%B' | Where-Object { $_ -match '(?i)co-authored-by|signed-off-by|generated with|claude|anthropic|openai|copilot|chatgpt' }).Count
Check '11' 'No co-author trailers or AI attribution in any commit message' ($trailers -eq 0) "$trailers lines found"
# A clone of kovo.bundle has the bundle file as origin: that is local, not a pushed copy. Only a
# network remote (http, https, ssh, git, or user@host:path) counts as pushed.
$network = @()
$local = @()
foreach ($name in @(& git remote)) {
  $urls = @(& git remote get-url --all $name) + @(& git remote get-url --push --all $name)
  if (@($urls | Where-Object { ($_ -match '^(https?|ssh|git)://') -or ($_ -match '^[^/\\:]+@[^/\\:]+:') }).Count) { $network += $name } else { $local += $name }
}
if ($network.Count) { $detail = 'network remote: ' + ($network -join ', ') }
elseif ($local.Count) { $detail = 'local only: ' + ($local -join ', ') + ' (a bundle or folder)' }
else { $detail = 'no remote' }
Check '11' 'Nothing pushed: no network remote configured' ($network.Count -eq 0) $detail

# --- Summary -----------------------------------------------------------------------------------
$failed = @($script:results | Where-Object { -not $_.pass })
Save 'summary.json' ($script:results | ConvertTo-Json -Depth 4)
Write-Host ''
foreach ($n in 1..11) {
  $rows = @($script:results | Where-Object { $_.criterion -eq "$n" })
  $f = @($rows | Where-Object { -not $_.pass }).Count
  if ($rows.Count -eq 0) { $state = 'not checked by this script' } elseif ($f -eq 0) { $state = 'pass' } else { $state = "FAIL ($f)" }
  Write-Host ("Criterion {0,2}: {1} ({2} checks)" -f $n, $state, $rows.Count)
}
Write-Host ("`n{0} checks, {1} failed. Logs: reports\tmp\verify\ (ignored by git)." -f $script:results.Count, $failed.Count)
Write-Host 'Not covered here: the website on a phone and a desktop browser (criterion 9, screenshots).'
if ($failed.Count) { exit 1 }
exit 0
