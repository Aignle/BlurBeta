param(
  [string]$EngineBaseUrl = "http://10.0.0.114:4310",
  [string]$AgentBaseUrl = "http://10.0.0.56:4311",
  [string]$EnvPath = ".env",
  [int]$WaitMs = 750,
  [int]$DelaySeconds = 3,
  [switch]$SkipPanicReset
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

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
$blockers = New-Object System.Collections.Generic.List[string]
$warnings = New-Object System.Collections.Generic.List[string]
$posture = $null
$rehearsal = $null
$correlation = $null
$panicReset = $null
$curseStateAfterReset = $null
$rehearsalAttempted = $false
$correlationChecked = $false
$panicResetAttempted = $false

$postureArgs = @(
  '-ExecutionPolicy', 'Bypass',
  '-File', (Join-Path $PSScriptRoot 'Assert-RehearsalPosture-TwoPC.ps1'),
  '-EngineBaseUrl', $EngineBaseUrl,
  '-AgentBaseUrl', $AgentBaseUrl,
  '-EnvPath', $EnvPath
)

$postureOutput = & powershell @postureArgs
$postureExitCode = $LASTEXITCODE
if (-not [string]::IsNullOrWhiteSpace([string]$postureOutput)) {
  try {
    $posture = ([string]$postureOutput) | ConvertFrom-Json
  } catch {
    $warnings.Add('posture helper output was not valid JSON')
  }
}
if ($postureExitCode -ne 0) {
  $postureFailure = Get-ObjectProperty -Object $posture -Name 'failureReason'
  if ([string]::IsNullOrWhiteSpace([string]$postureFailure)) {
    $postureFailure = "posture helper exited with $postureExitCode"
  }
  $blockers.Add("unsafe rehearsal posture: $postureFailure")
}

if ($blockers.Count -eq 0) {
  $rehearsalAttempted = $true
  $body = [ordered]@{
    resetFirst = $true
    clearCurseCooldowns = $true
    waitMs = $WaitMs
  } | ConvertTo-Json -Depth 5 -Compress

  try {
    $rehearsal = Invoke-RestMethod -Method Post -Uri "$EngineBaseUrl/api/rehearsal/galaxy" -ContentType 'application/json' -Body $body
  } catch {
    $blockers.Add("Galaxy rehearsal request failed: $(Get-HttpErrorMessage -ErrorRecord $_)")
  }
}

$rehearsalSummary = Get-ObjectProperty -Object $rehearsal -Name 'rehearsal'
$correlationId = Get-ObjectProperty -Object $rehearsalSummary -Name 'correlationId'

if ([string]::IsNullOrWhiteSpace([string]$correlationId) -and $null -ne $rehearsal) {
  $correlationId = Get-ObjectProperty -Object $rehearsal -Name 'correlationId'
}

if ([string]::IsNullOrWhiteSpace([string]$correlationId) -and $null -ne $rehearsal) {
  $blockers.Add('Galaxy rehearsal did not return a correlationId')
}

if ($DelaySeconds -gt 0) {
  Start-Sleep -Seconds $DelaySeconds
}

if (-not [string]::IsNullOrWhiteSpace([string]$correlationId)) {
  $correlationChecked = $true
  try {
    $correlation = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/debug/correlation/$correlationId"
  } catch {
    $blockers.Add("correlation request failed: $(Get-HttpErrorMessage -ErrorRecord $_)")
  }
}

$eventValues = if ($null -ne $correlation) { Get-ObjectProperty -Object $correlation -Name 'events' } else { $null }
$events = @($eventValues | Where-Object { $null -ne $_ })
$eventNames = Get-EventNames -Events $events
$playbackEvents = @($eventNames | Where-Object { $_ -like 'playback.*' })
$requiredEvents = @(
  'intake.received',
  'intake.viewer.gift',
  'curse.requested',
  'effect.requested',
  'effect.dispatched',
  'playback.requested',
  'effect.completed',
  'playback.completed'
)
$missingEvents = New-Object System.Collections.Generic.List[string]

if ($correlationChecked -and $null -ne $correlation) {
  foreach ($required in $requiredEvents) {
    if (-not (Test-ContainsEvent -Names $eventNames -Name $required)) {
      $missingEvents.Add($required)
    }
  }

  if (-not (Test-ContainsEvent -Names $eventNames -Name 'curse.applied') -and -not (Test-ContainsEvent -Names $eventNames -Name 'curse.extended')) {
    $missingEvents.Add('curse.applied or curse.extended')
  }

  if (-not (Test-ContainsEvent -Names $eventNames -Name 'playback.started') -and -not (Test-ContainsEvent -Names $eventNames -Name 'playback.queued')) {
    $missingEvents.Add('playback.started or playback.queued')
  }
}

if ($events.Count -eq 0 -and $null -ne $correlation) {
  $blockers.Add('correlation contains no events')
}

if ($missingEvents.Count -gt 0) {
  $blockers.Add("required events missing: $($missingEvents -join ', ')")
}

$effectFailures = @($eventNames | Where-Object {
  $_ -eq 'effect.failed' -or $_ -eq 'effect.skipped' -or $_ -eq 'effect.timed_out'
})
if ($effectFailures.Count -gt 0) {
  $blockers.Add("effect failures observed: $($effectFailures -join ', ')")
}

if ((Get-ObjectProperty -Object $rehearsalSummary -Name 'passed') -eq $false) {
  $blockers.Add('Galaxy rehearsal reported passed=false')
}

if (-not $SkipPanicReset) {
  $panicResetAttempted = $true
  try {
    $panicReset = Invoke-RestMethod -Method Post -Uri "$EngineBaseUrl/api/system/panic-reset" -Headers @{ Accept = 'application/json' }
  } catch {
    $blockers.Add("panic reset request failed: $(Get-HttpErrorMessage -ErrorRecord $_)")
  }

  try {
    $curseStateAfterReset = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/curse/state"
  } catch {
    $warnings.Add("curse state after reset request failed: $(Get-HttpErrorMessage -ErrorRecord $_)")
  }
}

$resetFailureValues = Get-ObjectProperty -Object $panicReset -Name 'failures'
$resetFailures = @($resetFailureValues | Where-Object { $null -ne $_ })
if (-not $SkipPanicReset -and $resetFailures.Count -gt 0) {
  $blockers.Add("panic reset reported failures: $($resetFailures.Count)")
}

$activeCurseValues = Get-ObjectProperty -Object $curseStateAfterReset -Name 'activeCurses'
$activeCursesAfterReset = @($activeCurseValues | Where-Object { $null -ne $_ })
if (-not $SkipPanicReset -and $null -ne $curseStateAfterReset -and $activeCursesAfterReset.Count -gt 0) {
  $blockers.Add("active curses remain after panic reset: $($activeCursesAfterReset.Count)")
}

$eventCounts = [ordered]@{}
foreach ($name in $eventNames) {
  if (-not $eventCounts.Contains($name)) {
    $eventCounts[$name] = 0
  }
  $eventCounts[$name] = $eventCounts[$name] + 1
}

$result = [ordered]@{
  ok = $blockers.Count -eq 0
  engineBaseUrl = $EngineBaseUrl
  agentBaseUrl = $AgentBaseUrl
  envPath = $EnvPath
  waitMs = $WaitMs
  delaySeconds = $DelaySeconds
  skipPanicReset = [bool]$SkipPanicReset
  postureOk = Get-ObjectProperty -Object $posture -Name 'ok'
  postureBlockers = @((Get-ObjectProperty -Object $posture -Name 'blockers'))
  postureFailureReason = Get-ObjectProperty -Object $posture -Name 'failureReason'
  rehearsalAttempted = $rehearsalAttempted
  rehearsal = $rehearsal
  correlationId = $correlationId
  correlationChecked = $correlationChecked
  eventCount = $events.Count
  eventNames = @($eventNames)
  eventCounts = $eventCounts
  missingEvents = @($missingEvents)
  playbackEvents = @($playbackEvents)
  playbackCompleted = Test-ContainsEvent -Names $eventNames -Name 'playback.completed'
  effectFailureCount = $effectFailures.Count
  panicResetAttempted = $panicResetAttempted
  panicReset = $panicReset
  resetFailureCount = $resetFailures.Count
  activeCurseCountAfterReset = if ($null -ne $curseStateAfterReset) { $activeCursesAfterReset.Count } else { $null }
  warnings = @($warnings)
  blockers = @($blockers)
  failureReason = if ($blockers.Count -gt 0) { $blockers -join '; ' } else { $null }
}

$result | ConvertTo-Json -Depth 16 -Compress

if ($blockers.Count -gt 0) {
  exit 1
}
