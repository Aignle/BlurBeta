param(
  [string]$BridgeBaseUrl = "http://127.0.0.1:45900",
  [string]$RepoRoot = "",
  [switch]$SkipStandby
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not $RepoRoot) {
  $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
}

$BridgeBaseUrl = $BridgeBaseUrl.TrimEnd('/')
$repoRootLower = $RepoRoot.ToLowerInvariant()

function Test-CommandContains([object]$Process, [string]$Needle) {
  $commandLine = [string]$Process.CommandLine
  return $commandLine.ToLowerInvariant().Contains($Needle.ToLowerInvariant())
}

function Get-BlurBetaTargets {
  $processes = Get-CimInstance Win32_Process |
    Where-Object {
      $name = [string]$_.Name
      $commandLine = [string]$_.CommandLine
      $executablePath = [string]$_.ExecutablePath
      $lowerCommand = $commandLine.ToLowerInvariant()
      $lowerPath = $executablePath.ToLowerInvariant()

      (($name -in @('node.exe', 'cmd.exe')) -and $lowerCommand.Contains('bluroverlaybridge.mjs')) -or
      (($name -in @('powershell.exe', 'pwsh.exe')) -and $lowerCommand.Contains('blurbridgehotkeys.ps1')) -or
      ($name -eq 'BlurScreenOverlay.exe') -or
      $lowerPath.EndsWith('\blur screen\bin\debug\blurscreenoverlay.exe') -or
      (($name -eq 'cmd.exe') -and (
        $lowerCommand.Contains('start-blur-beta-lan.cmd') -or
        $lowerCommand.Contains('start-blur-beta.cmd') -or
        $lowerCommand.Contains('start-blurbridge.cmd') -or
        $lowerCommand.Contains('start-bluroverlay.cmd')
      ))
    }

  foreach ($process in $processes) {
    $commandLine = [string]$process.CommandLine
    $executablePath = [string]$process.ExecutablePath
    $pathMatchesRepo = $executablePath.ToLowerInvariant().Contains($repoRootLower) -or $commandLine.ToLowerInvariant().Contains($repoRootLower)
    $isUniqueBlurProcess = [string]$process.Name -eq 'BlurScreenOverlay.exe' -or $commandLine.ToLowerInvariant().Contains('bluroverlaybridge.mjs') -or $commandLine.ToLowerInvariant().Contains('blurbridgehotkeys.ps1')

    if ($pathMatchesRepo -or $isUniqueBlurProcess) {
      $process
    }
  }
}

$standbyResult = $null
if (-not $SkipStandby) {
  try {
    $standbyResult = Invoke-RestMethod -Method Post -Uri "$BridgeBaseUrl/standby" -TimeoutSec 3
  } catch {
    $standbyResult = [pscustomobject]@{
      ok = $false
      error = $_.Exception.Message
    }
  }
}

$targets = @(Get-BlurBetaTargets | Sort-Object ProcessId -Unique)
$stopped = @()
$failed = @()

foreach ($target in $targets) {
  $item = [ordered]@{
    processId = $target.ProcessId
    name = $target.Name
  }

  try {
    Stop-Process -Id $target.ProcessId -Force -ErrorAction Stop
    $item.status = 'stopped'
    $stopped += [pscustomobject]$item
  } catch {
    $item.status = 'failed'
    $item.error = $_.Exception.Message
    $failed += [pscustomobject]$item
  }
}

$summary = [ordered]@{
  ok = ($failed.Count -eq 0)
  bridgeBaseUrl = $BridgeBaseUrl
  standby = $standbyResult
  stoppedCount = $stopped.Count
  failedCount = $failed.Count
  stopped = $stopped
  failed = $failed
}

$summary | ConvertTo-Json -Depth 8 -Compress

if ($failed.Count -gt 0) {
  exit 1
}
