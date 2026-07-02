param(
  [string]$EngineBaseUrl = $env:ENGINE_BASE_URL
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($EngineBaseUrl)) {
  $EngineBaseUrl = "http://127.0.0.1:4310"
}

$EngineBaseUrl = $EngineBaseUrl.TrimEnd('/')

function Write-Step([string]$msg) {
  Write-Host "[preflight] $msg"
}

Write-Step "Requesting preflight report from $EngineBaseUrl ..."
$report = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/preflight"

$failCount = 0
$warnCount = 0

foreach ($check in $report.checks) {
  switch ($check.status) {
    'pass' { Write-Host "[PASS] $($check.id) - $($check.message)" -ForegroundColor Green }
    'warn' { Write-Host "[WARN] $($check.id) - $($check.message)" -ForegroundColor Yellow; $warnCount++ }
    'fail' { Write-Host "[FAIL] $($check.id) - $($check.message)" -ForegroundColor Red; $failCount++ }
    default { Write-Host "[INFO] $($check.id) - $($check.message)" }
  }
}

if ($report.capabilities) {
  Write-Step "Capability summary"
  foreach ($capability in $report.capabilities) {
    $prefix = switch ($capability.status) {
      'pass' { '[PASS]' }
      'warn' { '[WARN]' }
      'fail' { '[FAIL]' }
      default { '[INFO]' }
    }
    $color = switch ($capability.status) {
      'pass' { 'Green' }
      'warn' { 'Yellow' }
      'fail' { 'Red' }
      default { 'White' }
    }
    $safeText = if ($capability.safe) { 'safe' } else { 'not safe' }
    Write-Host "$prefix capability.$($capability.id) - $safeText - $($capability.message)" -ForegroundColor $color
    if ($capability.PSObject.Properties.Name -contains 'blockers' -and $capability.blockers) {
      foreach ($blocker in $capability.blockers) {
        Write-Host "        blocker: $blocker" -ForegroundColor $color
      }
    }
  }
}

Write-Step "Completed. fails=$failCount warnings=$warnCount"
if ($failCount -gt 0) {
  exit 1
}
