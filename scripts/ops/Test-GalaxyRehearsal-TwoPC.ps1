param(
  [string]$EngineBaseUrl = "http://10.0.0.114:4310",
  [string]$AgentBaseUrl = "http://10.0.0.56:4311",
  [int]$WaitMs = 750,
  [int]$DelaySeconds = 3,
  [bool]$ResetFirst = $true,
  [bool]$ClearCurseCooldowns = $true,
  [string]$AgentSecret = "",
  [string]$AgentEnvPath = "",
  [switch]$RequirePlaybackCompleted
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

function Get-EventNames($Events) {
  $names = New-Object System.Collections.Generic.List[string]
  foreach ($event in @($Events)) {
    if ($null -eq $event) {
      continue
    }

    $property = $event.PSObject.Properties['event']
    if ($null -ne $property -and -not [string]::IsNullOrWhiteSpace([string]$property.Value)) {
      $names.Add([string]$property.Value)
    }
  }
  return $names
}

function Test-ContainsEvent([System.Collections.Generic.List[string]]$Names, [string]$Name) {
  if ($null -eq $Names) {
    return $false
  }

  return $Names.Contains($Name)
}

$EngineBaseUrl = $EngineBaseUrl.TrimEnd('/')
$AgentBaseUrl = $AgentBaseUrl.TrimEnd('/')
$secretInfo = Resolve-AgentSecret -ProvidedSecret $AgentSecret -ProvidedEnvPath $AgentEnvPath
$failureReasons = New-Object System.Collections.Generic.List[string]
$warnings = New-Object System.Collections.Generic.List[string]
$readiness = $null
$rehearsal = $null
$correlation = $null
$curseState = $null
$agentStatus = $null

try {
  $readiness = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/operator/rehearsal-readiness"
} catch {
  $message = Get-HttpErrorMessage -ErrorRecord $_
  $failureReasons.Add("rehearsal readiness request failed: $message")
}

if ($null -ne $readiness) {
  if ((Get-ObjectProperty -Object $readiness -Name 'manualRehearsalReady') -ne $true) {
    $failureReasons.Add('manualRehearsalReady is false')
  }
  if ((Get-ObjectProperty -Object $readiness -Name 'liveTikTokCanTriggerCurse') -eq $true) {
    $failureReasons.Add('live TikTok can trigger curse; refusing rehearsal')
  }
  $liveGate = Get-ObjectProperty -Object $readiness -Name 'liveTikTokGate'
  if ((Get-ObjectProperty -Object $liveGate -Name 'armed') -eq $true) {
    $failureReasons.Add('live TikTok is armed; refusing rehearsal')
  }
  if ((Get-ObjectProperty -Object $liveGate -Name 'configAllowsInput') -eq $true) {
    $failureReasons.Add('CURSE_ALLOW_LIVE_TIKTOK_INPUT appears enabled; refusing rehearsal')
  }
  $connectors = Get-ObjectProperty -Object $readiness -Name 'connectors'
  $serial = Get-ObjectProperty -Object $connectors -Name 'serial'
  $serialMode = Get-ObjectProperty -Object $serial -Name 'mode'
  if ($serialMode -eq 'live') {
    $failureReasons.Add('serial connector is live; refusing rehearsal')
  }
}

if ($failureReasons.Count -eq 0) {
  $body = [ordered]@{
    resetFirst = $ResetFirst
    clearCurseCooldowns = $ClearCurseCooldowns
    waitMs = $WaitMs
  } | ConvertTo-Json -Depth 5 -Compress

  try {
    $rehearsal = Invoke-RestMethod -Method Post -Uri "$EngineBaseUrl/api/rehearsal/galaxy" -ContentType 'application/json' -Body $body
  } catch {
    $message = Get-HttpErrorMessage -ErrorRecord $_
    $failureReasons.Add("Galaxy rehearsal request failed: $message")
  }
}

$rehearsalSummary = Get-ObjectProperty -Object $rehearsal -Name 'rehearsal'
$correlationId = Get-ObjectProperty -Object $rehearsalSummary -Name 'correlationId'

if (-not [string]::IsNullOrWhiteSpace($correlationId)) {
  try {
    $correlation = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/debug/correlation/$correlationId"
  } catch {
    $message = Get-HttpErrorMessage -ErrorRecord $_
    $failureReasons.Add("correlation request failed: $message")
  }
}

try {
  $curseState = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/curse/state"
} catch {
  $warnings.Add("curse state request failed: $(Get-HttpErrorMessage -ErrorRecord $_)")
}

if ($DelaySeconds -gt 0) {
  Start-Sleep -Seconds $DelaySeconds
}

if ([string]::IsNullOrWhiteSpace([string]$secretInfo.secret)) {
  $warnings.Add('agent status skipped because AGENT_SHARED_SECRET was not available')
} else {
  try {
    $agentStatus = Invoke-RestMethod -Method Get -Uri "$AgentBaseUrl/status" -Headers @{ 'x-agent-secret' = $secretInfo.secret }
  } catch {
    $warnings.Add("agent status request failed: $(Get-HttpErrorMessage -ErrorRecord $_)")
  }
}

$events = @((Get-ObjectProperty -Object $correlation -Name 'events'))
$eventNames = Get-EventNames -Events $events
$playbackEvents = @($eventNames | Where-Object { $_ -like 'playback.*' })
$playbackCompleted = Test-ContainsEvent -Names $eventNames -Name 'playback.completed'
$effectsFailed = @($eventNames | Where-Object {
  $_ -eq 'effect.failed' -or $_ -eq 'effect.skipped' -or $_ -eq 'effect.timed_out'
})

$requiredEvents = @(
  'intake.viewer.gift',
  'curse.requested',
  'curse.applied',
  'effect.requested',
  'effect.completed'
)
$missingEvents = New-Object System.Collections.Generic.List[string]
foreach ($required in $requiredEvents) {
  if (-not (Test-ContainsEvent -Names $eventNames -Name $required)) {
    $missingEvents.Add($required)
  }
}

if ($missingEvents.Count -gt 0 -and $null -ne $rehearsal) {
  $failureReasons.Add("required rehearsal events missing: $($missingEvents -join ', ')")
}
if ($effectsFailed.Count -gt 0) {
  $failureReasons.Add("effect failures observed: $($effectsFailed -join ', ')")
}
if ((Get-ObjectProperty -Object $rehearsalSummary -Name 'passed') -eq $false) {
  $failureReasons.Add('Galaxy rehearsal reported passed=false')
}
if ($RequirePlaybackCompleted -and -not $playbackCompleted) {
  $failureReasons.Add('playback.completed was not observed')
}

$agentStatusData = Get-ObjectProperty -Object $agentStatus -Name 'data'
$eventCounts = [ordered]@{}
foreach ($name in $eventNames) {
  if (-not $eventCounts.Contains($name)) {
    $eventCounts[$name] = 0
  }
  $eventCounts[$name] = $eventCounts[$name] + 1
}

$result = [ordered]@{
  ok = $failureReasons.Count -eq 0
  engineBaseUrl = $EngineBaseUrl
  agentBaseUrl = $AgentBaseUrl
  agentEnvPathUsed = $secretInfo.path
  waitMs = $WaitMs
  delaySeconds = $DelaySeconds
  resetFirst = $ResetFirst
  clearCurseCooldowns = $ClearCurseCooldowns
  readiness = [ordered]@{
    manualRehearsalReady = Get-ObjectProperty -Object $readiness -Name 'manualRehearsalReady'
    liveTikTokCanTriggerCurse = Get-ObjectProperty -Object $readiness -Name 'liveTikTokCanTriggerCurse'
    serialAudienceSafe = Get-ObjectProperty -Object $readiness -Name 'serialAudienceSafe'
  }
  rehearsal = $rehearsal
  correlationId = $correlationId
  eventCounts = $eventCounts
  missingEvents = @($missingEvents)
  playbackEvents = @($playbackEvents)
  playbackCompleted = $playbackCompleted
  effectsFailedCount = $effectsFailed.Count
  curseState = [ordered]@{
    activeCurseCount = @((Get-ObjectProperty -Object $curseState -Name 'activeCurses')).Count
    clarity = Get-ObjectProperty -Object $curseState -Name 'clarity'
  }
  agentStatus = $agentStatus
  audioCommandAvailable = Get-ObjectProperty -Object $agentStatusData -Name 'audioCommandAvailable'
  currentFile = Get-ObjectProperty -Object $agentStatusData -Name 'currentFile'
  playing = Get-ObjectProperty -Object $agentStatusData -Name 'playing'
  queueLength = Get-ObjectProperty -Object $agentStatusData -Name 'queueLength'
  warnings = @($warnings)
  failureReason = if ($failureReasons.Count -gt 0) { $failureReasons -join '; ' } else { $null }
}

$result | ConvertTo-Json -Depth 16 -Compress

if ($failureReasons.Count -gt 0) {
  exit 1
}
