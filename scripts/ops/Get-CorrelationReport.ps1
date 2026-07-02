param(
  [string]$EngineBaseUrl = "http://10.0.0.114:4310",
  [Parameter(Mandatory = $true)]
  [string]$CorrelationId,
  [switch]$RequirePlaybackCompleted
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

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
$failureReasons = New-Object System.Collections.Generic.List[string]
$report = $null

try {
  $report = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/debug/correlation/$CorrelationId"
} catch {
  $message = Get-HttpErrorMessage -ErrorRecord $_
  $failureReasons.Add("correlation request failed: $message")
}

$events = @()
if ($null -ne $report) {
  $events = @($report.events)
  if ($events.Count -eq 0) {
    $failureReasons.Add('correlation contains no events')
  }
}

$eventNames = Get-EventNames -Events $events
$requiredCoreEvents = @(
  'effect.requested',
  'effect.dispatched',
  'effect.completed'
)
$missingCoreEvents = New-Object System.Collections.Generic.List[string]
foreach ($required in $requiredCoreEvents) {
  if (-not (Test-ContainsEvent -Names $eventNames -Name $required)) {
    $missingCoreEvents.Add($required)
  }
}

$playbackEvents = @($eventNames | Where-Object { $_ -like 'playback.*' })
$playbackCompleted = Test-ContainsEvent -Names $eventNames -Name 'playback.completed'
if ($RequirePlaybackCompleted -and -not $playbackCompleted) {
  $failureReasons.Add('playback.completed was not observed')
}

$effectFailures = @($eventNames | Where-Object {
  $_ -eq 'effect.failed' -or $_ -eq 'effect.skipped' -or $_ -eq 'effect.timed_out'
})
if ($effectFailures.Count -gt 0) {
  $failureReasons.Add("effect failures observed: $($effectFailures -join ', ')")
}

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
  correlationId = $CorrelationId
  eventCount = $events.Count
  eventNames = @($eventNames)
  eventCounts = $eventCounts
  missingCoreEvents = @($missingCoreEvents)
  playbackEvents = @($playbackEvents)
  playbackCompleted = $playbackCompleted
  effectFailureCount = $effectFailures.Count
  failureReason = if ($failureReasons.Count -gt 0) { $failureReasons -join '; ' } else { $null }
}

$result | ConvertTo-Json -Depth 10 -Compress

if ($failureReasons.Count -gt 0) {
  exit 1
}
