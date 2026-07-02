param(
  [string]$EngineBaseUrl = "http://10.0.0.114:4310",
  [string]$AgentBaseUrl = "http://10.0.0.56:4311",
  [string]$ExpectedTikTokMode = "manual",
  [string]$AgentSecret = "",
  [string]$AgentEnvPath = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-RepoRoot {
  return (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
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

function Resolve-AgentSecret([string]$ProvidedSecret, [string]$ProvidedEnvPath) {
  if (-not [string]::IsNullOrWhiteSpace($ProvidedSecret)) {
    return [ordered]@{
      secret = $ProvidedSecret
      path = $null
    }
  }

  $repoRoot = Get-RepoRoot
  $candidatePaths = @()
  if (-not [string]::IsNullOrWhiteSpace($ProvidedEnvPath)) {
    $candidatePaths += $ProvidedEnvPath
  }
  $candidatePaths += (Join-Path $repoRoot 'release\agent-oneclick\.env')
  $candidatePaths += (Join-Path $repoRoot '.env')

  foreach ($candidatePath in $candidatePaths) {
    $candidateSecret = Get-EnvValue -Path $candidatePath -Name 'AGENT_SHARED_SECRET'
    if (-not [string]::IsNullOrWhiteSpace($candidateSecret)) {
      return [ordered]@{
        secret = $candidateSecret
        path = $candidatePath
      }
    }
  }

  return [ordered]@{
    secret = ''
    path = $null
  }
}

$EngineBaseUrl = $EngineBaseUrl.TrimEnd('/')
$AgentBaseUrl = $AgentBaseUrl.TrimEnd('/')
$secretInfo = Resolve-AgentSecret -ProvidedSecret $AgentSecret -ProvidedEnvPath $AgentEnvPath
$blockers = New-Object System.Collections.Generic.List[string]
$warnings = New-Object System.Collections.Generic.List[string]

try {
  $preflight = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/preflight"
  $readiness = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/operator/readiness"
  $rehearsalReadiness = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/operator/rehearsal-readiness"
  $liveTikTokStatus = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/operator/live-tiktok/status"
  $connectors = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/connectors"
} catch {
  $message = Get-HttpErrorMessage -ErrorRecord $_
  $result = [ordered]@{
    ok = $false
    engineBaseUrl = $EngineBaseUrl
    agentBaseUrl = $AgentBaseUrl
    failureReason = "engine readiness request failed: $message"
  }
  $result | ConvertTo-Json -Depth 8 -Compress
  exit 1
}

$agentStatus = $null
if ([string]::IsNullOrWhiteSpace([string]$secretInfo.secret)) {
  $blockers.Add('agent status could not be checked because AGENT_SHARED_SECRET was not available')
} else {
  try {
    $agentStatus = Invoke-RestMethod -Method Get -Uri "$AgentBaseUrl/status" -Headers @{ 'x-agent-secret' = $secretInfo.secret }
  } catch {
    $blockers.Add("agent status request failed: $(Get-HttpErrorMessage -ErrorRecord $_)")
  }
}

$summary = Get-ObjectProperty -Object $preflight -Name 'summary'
$preflightFailCount = Get-ObjectProperty -Object $summary -Name 'fail'
if ($preflightFailCount -gt 0) {
  $blockers.Add("preflight reported $preflightFailCount failures")
}

$checks = Get-ObjectProperty -Object $preflight -Name 'checks'
$capabilities = Get-ObjectProperty -Object $preflight -Name 'capabilities'
$agentReachable = Get-ById -Items $checks -Id 'agent.reachable'
$agentCompatibility = Get-ById -Items $checks -Id 'agent.compatibility'
$agentAudio = Get-ById -Items $checks -Id 'connector.agent-audio'
$walkonAudioTesting = Get-ById -Items $capabilities -Id 'walkonAudioTesting'
$curseManualTesting = Get-ById -Items $capabilities -Id 'curseManualTesting'

if ((Get-ObjectProperty -Object $agentReachable -Name 'status') -ne 'pass') {
  $blockers.Add('agent.reachable did not pass')
}
if ((Get-ObjectProperty -Object $agentCompatibility -Name 'status') -ne 'pass') {
  $blockers.Add('agent.compatibility did not pass')
}
if ((Get-ObjectProperty -Object $agentAudio -Name 'status') -ne 'pass') {
  $blockers.Add('connector.agent-audio did not pass')
}
if ((Get-ObjectProperty -Object $walkonAudioTesting -Name 'safe') -ne $true) {
  $blockers.Add('walkonAudioTesting is not safe')
}
if ((Get-ObjectProperty -Object $curseManualTesting -Name 'safe') -ne $true) {
  $blockers.Add('curseManualTesting is not safe')
}

$manualRehearsalReady = Get-ObjectProperty -Object $readiness -Name 'manualRehearsalReady'
if ($manualRehearsalReady -ne $true) {
  $blockers.Add('manualRehearsalReady is false')
}

$tiktok = Get-ObjectProperty -Object $readiness -Name 'tiktok'
$tiktokMode = Get-ObjectProperty -Object $tiktok -Name 'mode'
if (-not [string]::IsNullOrWhiteSpace($ExpectedTikTokMode) -and $tiktokMode -ne $ExpectedTikTokMode) {
  $blockers.Add("TikTok mode is $tiktokMode; expected $ExpectedTikTokMode")
}

$liveArmed = Get-ObjectProperty -Object $liveTikTokStatus -Name 'armed'
$liveCanTrigger = Get-ObjectProperty -Object $liveTikTokStatus -Name 'liveTikTokCanTriggerCurse'
$configAllowsInput = Get-ObjectProperty -Object $liveTikTokStatus -Name 'configAllowsInput'
if ($liveArmed -eq $true -or $liveCanTrigger -eq $true -or $configAllowsInput -eq $true) {
  $blockers.Add('live TikTok gate is not disarmed/blocked')
}

$connectorsObject = Get-ObjectProperty -Object $readiness -Name 'connectors'
$serial = Get-ObjectProperty -Object $connectorsObject -Name 'serial'
$serialMode = Get-ObjectProperty -Object $serial -Name 'mode'
if ($serialMode -eq 'live') {
  $blockers.Add('serial connector is live')
}

$panicReset = Get-ObjectProperty -Object $readiness -Name 'panicReset'
$panicResetAvailable = Get-ObjectProperty -Object $panicReset -Name 'available'
if ($panicResetAvailable -ne $true) {
  $blockers.Add('panic reset is not available')
}

foreach ($warning in @((Get-ObjectProperty -Object $readiness -Name 'warnings'))) {
  if (-not [string]::IsNullOrWhiteSpace([string]$warning)) {
    $warnings.Add([string]$warning)
  }
}

$agentStatusData = Get-ObjectProperty -Object $agentStatus -Name 'data'
$result = [ordered]@{
  ok = $blockers.Count -eq 0
  engineBaseUrl = $EngineBaseUrl
  agentBaseUrl = $AgentBaseUrl
  agentEnvPathUsed = $secretInfo.path
  preflightSummary = $summary
  agentReachable = Get-ObjectProperty -Object $agentReachable -Name 'status'
  agentCompatibility = Get-ObjectProperty -Object $agentCompatibility -Name 'status'
  agentAudio = Get-ObjectProperty -Object $agentAudio -Name 'status'
  audioCommandAvailable = Get-ObjectProperty -Object $agentStatusData -Name 'audioCommandAvailable'
  manualRehearsalReady = $manualRehearsalReady
  curseManualTestingSafe = Get-ObjectProperty -Object $curseManualTesting -Name 'safe'
  tiktokMode = $tiktokMode
  liveTikTokArmed = $liveArmed
  configAllowsLiveTikTokInput = $configAllowsInput
  liveTikTokCanTriggerCurse = $liveCanTrigger
  serialMode = $serialMode
  panicResetAvailable = $panicResetAvailable
  connectorCount = @((Get-ObjectProperty -Object $connectors -Name 'connectors')).Count
  rehearsalReadinessOk = Get-ObjectProperty -Object $rehearsalReadiness -Name 'ok'
  blockers = @($blockers)
  warnings = @($warnings)
  failureReason = if ($blockers.Count -gt 0) { $blockers -join '; ' } else { $null }
}

$result | ConvertTo-Json -Depth 12 -Compress

if ($blockers.Count -gt 0) {
  exit 1
}
