param(
  [string]$EngineBaseUrl = "http://10.0.0.114:4310",
  [string]$AgentBaseUrl = "http://10.0.0.56:4311",
  [string]$EnvPath = ".env"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-RepoRoot {
  return (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
}

function Resolve-LocalPath([string]$Path) {
  if ([string]::IsNullOrWhiteSpace($Path)) {
    return $null
  }

  if ([System.IO.Path]::IsPathRooted($Path)) {
    return $Path
  }

  return (Join-Path (Get-RepoRoot) $Path)
}

function Get-EnvValue([string]$Path, [string]$Name) {
  if ([string]::IsNullOrWhiteSpace($Path) -or -not (Test-Path -LiteralPath $Path)) {
    return $null
  }

  $line = Get-Content -LiteralPath $Path |
    Where-Object { $_ -match "^\s*$([regex]::Escape($Name))\s*=" } |
    Select-Object -First 1

  if (-not $line) {
    return $null
  }

  return (($line -split '=', 2)[1]).Trim()
}

function Get-ObjectProperty($Object, [string]$Name) {
  if ($null -eq $Object) {
    return $null
  }

  $property = $Object.PSObject.Properties[$Name]
  if ($null -eq $property) {
    return $null
  }

  return $property.Value
}

function Get-ById($Items, [string]$Id) {
  foreach ($item in @($Items)) {
    if ((Get-ObjectProperty -Object $item -Name 'id') -eq $Id) {
      return $item
    }
  }
  return $null
}

function Get-HttpErrorMessage($ErrorRecord) {
  $message = $ErrorRecord.Exception.Message
  try {
    $response = $ErrorRecord.Exception.Response
    if ($null -ne $response) {
      $stream = $response.GetResponseStream()
      if ($null -ne $stream) {
        $reader = New-Object System.IO.StreamReader($stream)
        $body = $reader.ReadToEnd()
        if (-not [string]::IsNullOrWhiteSpace($body)) {
          return $body
        }
      }
    }
  } catch {
    return $message
  }

  return $message
}

function Test-IsOne([object]$Value) {
  return [string]$Value -eq '1'
}

function Test-IsZero([object]$Value) {
  return [string]$Value -eq '0'
}

function Test-IsDisabled([object]$Value) {
  $text = ([string]$Value).Trim().ToLowerInvariant()
  return $text -eq '0' -or $text -eq 'false' -or $text -eq ''
}

$EngineBaseUrl = $EngineBaseUrl.TrimEnd('/')
$AgentBaseUrl = $AgentBaseUrl.TrimEnd('/')
$resolvedEnvPath = Resolve-LocalPath -Path $EnvPath
$blockers = New-Object System.Collections.Generic.List[string]
$warnings = New-Object System.Collections.Generic.List[string]

$envSummary = [ordered]@{
  path = $resolvedEnvPath
  tiktokMode = Get-EnvValue -Path $resolvedEnvPath -Name 'TIKTOK_MODE'
  curseEnabled = Get-EnvValue -Path $resolvedEnvPath -Name 'CURSE_ENABLED'
  curseAudioEnabled = Get-EnvValue -Path $resolvedEnvPath -Name 'CURSE_AUDIO_ENABLED'
  curseAllowLiveTikTokInput = Get-EnvValue -Path $resolvedEnvPath -Name 'CURSE_ALLOW_LIVE_TIKTOK_INPUT'
  curseSerialEnabled = Get-EnvValue -Path $resolvedEnvPath -Name 'CURSE_SERIAL_ENABLED'
  serialDryRun = Get-EnvValue -Path $resolvedEnvPath -Name 'SERIAL_DRY_RUN'
  serialAudienceCertified = Get-EnvValue -Path $resolvedEnvPath -Name 'SERIAL_AUDIENCE_CERTIFIED'
}

if (-not (Test-Path -LiteralPath $resolvedEnvPath)) {
  $blockers.Add("env file not found: $resolvedEnvPath")
}

if ($envSummary.tiktokMode -ne 'manual') {
  $blockers.Add("TIKTOK_MODE is $($envSummary.tiktokMode); expected manual")
}
if (-not (Test-IsOne -Value $envSummary.curseEnabled)) {
  $blockers.Add("CURSE_ENABLED is $($envSummary.curseEnabled); expected 1")
}
if (-not (Test-IsOne -Value $envSummary.curseAudioEnabled)) {
  $blockers.Add("CURSE_AUDIO_ENABLED is $($envSummary.curseAudioEnabled); expected 1")
}
if (-not (Test-IsZero -Value $envSummary.curseAllowLiveTikTokInput)) {
  $blockers.Add("CURSE_ALLOW_LIVE_TIKTOK_INPUT is $($envSummary.curseAllowLiveTikTokInput); expected 0")
}
if (-not (Test-IsDisabled -Value $envSummary.curseSerialEnabled)) {
  $blockers.Add("CURSE_SERIAL_ENABLED is $($envSummary.curseSerialEnabled); expected disabled")
}
if (-not (Test-IsOne -Value $envSummary.serialDryRun)) {
  $blockers.Add("SERIAL_DRY_RUN is $($envSummary.serialDryRun); expected 1")
}
if (-not (Test-IsZero -Value $envSummary.serialAudienceCertified)) {
  $blockers.Add("SERIAL_AUDIENCE_CERTIFIED is $($envSummary.serialAudienceCertified); expected 0")
}

$preflight = $null
$readiness = $null
$rehearsalReadiness = $null
$liveTikTokStatus = $null

try {
  $preflight = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/preflight"
  $readiness = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/operator/readiness"
  $rehearsalReadiness = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/operator/rehearsal-readiness"
  $liveTikTokStatus = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/operator/live-tiktok/status"
} catch {
  $blockers.Add("readiness request failed: $(Get-HttpErrorMessage -ErrorRecord $_)")
}

$checks = Get-ObjectProperty -Object $preflight -Name 'checks'
$capabilities = Get-ObjectProperty -Object $preflight -Name 'capabilities'
$agentAudio = Get-ById -Items $checks -Id 'connector.agent-audio'
$walkonAudioTesting = Get-ById -Items $capabilities -Id 'walkonAudioTesting'
$manualIntakeTesting = Get-ById -Items $capabilities -Id 'manualIntakeTesting'
$curseManualTesting = Get-ById -Items $capabilities -Id 'curseManualTesting'

if ((Get-ObjectProperty -Object $agentAudio -Name 'status') -ne 'pass') {
  $blockers.Add('connector.agent-audio did not pass')
}
if ((Get-ObjectProperty -Object $walkonAudioTesting -Name 'safe') -ne $true) {
  $blockers.Add('walkonAudioTesting is not safe')
}
if ((Get-ObjectProperty -Object $manualIntakeTesting -Name 'safe') -ne $true) {
  $blockers.Add('manualIntakeTesting is not safe')
}
if ((Get-ObjectProperty -Object $curseManualTesting -Name 'safe') -ne $true) {
  $blockers.Add('curseManualTesting is not safe')
}

$liveArmed = Get-ObjectProperty -Object $liveTikTokStatus -Name 'armed'
$configAllowsInput = Get-ObjectProperty -Object $liveTikTokStatus -Name 'configAllowsInput'
$liveCanTrigger = Get-ObjectProperty -Object $liveTikTokStatus -Name 'liveTikTokCanTriggerCurse'
if ($liveArmed -eq $true) {
  $blockers.Add('live TikTok is armed')
}
if ($configAllowsInput -eq $true) {
  $blockers.Add('CURSE_ALLOW_LIVE_TIKTOK_INPUT is enabled at runtime')
}
if ($liveCanTrigger -eq $true) {
  $blockers.Add('live TikTok can trigger curse')
}

$readinessConnectors = Get-ObjectProperty -Object $readiness -Name 'connectors'
$serial = Get-ObjectProperty -Object $readinessConnectors -Name 'serial'
$serialMode = Get-ObjectProperty -Object $serial -Name 'mode'
$serialAudienceSafe = Get-ObjectProperty -Object $readiness -Name 'serialAudienceSafe'
if ($serialMode -eq 'live') {
  $blockers.Add('serial connector is live')
}
if ($serialAudienceSafe -eq $true) {
  $blockers.Add('serial is audience-safe/live; expected non-live posture')
}

if ((Get-ObjectProperty -Object $readiness -Name 'manualRehearsalReady') -ne $true) {
  $blockers.Add('manualRehearsalReady is false')
}
if ((Get-ObjectProperty -Object $rehearsalReadiness -Name 'manualRehearsalReady') -ne $true) {
  $blockers.Add('rehearsal-readiness manualRehearsalReady is false')
}

$panicReset = Get-ObjectProperty -Object $readiness -Name 'panicReset'
if ((Get-ObjectProperty -Object $panicReset -Name 'available') -ne $true) {
  $warnings.Add('panic reset was not reported available')
}

$result = [ordered]@{
  ok = $blockers.Count -eq 0
  engineBaseUrl = $EngineBaseUrl
  agentBaseUrl = $AgentBaseUrl
  env = $envSummary
  agentAudio = Get-ObjectProperty -Object $agentAudio -Name 'status'
  walkonAudioTestingSafe = Get-ObjectProperty -Object $walkonAudioTesting -Name 'safe'
  manualIntakeTestingSafe = Get-ObjectProperty -Object $manualIntakeTesting -Name 'safe'
  curseManualTestingSafe = Get-ObjectProperty -Object $curseManualTesting -Name 'safe'
  manualRehearsalReady = Get-ObjectProperty -Object $readiness -Name 'manualRehearsalReady'
  liveTikTokArmed = $liveArmed
  configAllowsLiveTikTokInput = $configAllowsInput
  liveTikTokCanTriggerCurse = $liveCanTrigger
  serialMode = $serialMode
  serialAudienceSafe = $serialAudienceSafe
  warnings = @($warnings)
  blockers = @($blockers)
  failureReason = if ($blockers.Count -gt 0) { $blockers -join '; ' } else { $null }
}

$result | ConvertTo-Json -Depth 12 -Compress

if ($blockers.Count -gt 0) {
  exit 1
}
