param(
  [string]$EngineBaseUrl = "http://10.0.0.114:4310",
  [string]$AgentBaseUrl = "http://10.0.0.56:4311",
  [ValidateSet("WalkonTest", "AgentPlay")]
  [string]$Mode = "WalkonTest",
  [int]$SongId = 1,
  [string]$Filename = "sie-test-tone.wav",
  [int]$DelaySeconds = 6,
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

function Resolve-AgentSecret([string]$ProvidedSecret, [string]$ProvidedEnvPath) {
  if (-not [string]::IsNullOrWhiteSpace($ProvidedSecret)) {
    return [ordered]@{ secret = $ProvidedSecret; path = $null }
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
      return [ordered]@{ secret = $candidateSecret; path = $candidatePath }
    }
  }

  return [ordered]@{ secret = ""; path = $null }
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

function ConvertFrom-JsonSafe([string]$Raw) {
  if ([string]::IsNullOrWhiteSpace($Raw)) {
    return $null
  }

  try {
    return $Raw | ConvertFrom-Json
  } catch {
    return $null
  }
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

function Get-RecentLogs([string]$BaseUrl, [int]$Limit) {
  try {
    return @(Invoke-RestMethod -Method Get -Uri "$BaseUrl/api/logs?limit=$Limit")
  } catch {
    return @()
  }
}

function Get-MaxLogId($Logs) {
  $max = 0
  foreach ($log in @($Logs)) {
    $id = Get-ObjectProperty -Object $log -Name 'id'
    if ($null -ne $id -and [int]$id -gt $max) {
      $max = [int]$id
    }
  }
  return $max
}

function Find-WalkonCorrelation($Logs, [int]$AfterId) {
  $candidates = New-Object System.Collections.Generic.List[object]

  foreach ($log in @($Logs | Sort-Object id)) {
    $id = Get-ObjectProperty -Object $log -Name 'id'
    if ($null -eq $id -or [int]$id -le $AfterId) {
      continue
    }

    $eventName = [string](Get-ObjectProperty -Object $log -Name 'event')
    $envelope = ConvertFrom-JsonSafe -Raw ([string](Get-ObjectProperty -Object $log -Name 'data_json'))
    $source = Get-ObjectProperty -Object $envelope -Name 'source'
    $sourceId = [string](Get-ObjectProperty -Object $source -Name 'id')
    $payload = Get-ObjectProperty -Object $envelope -Name 'payload'
    $mode = [string](Get-ObjectProperty -Object $payload -Name 'mode')
    $correlationId = [string](Get-ObjectProperty -Object $envelope -Name 'correlationId')

    if ([string]::IsNullOrWhiteSpace($correlationId)) {
      continue
    }

    if ($sourceId -eq 'walkon.test' -or ($eventName -eq 'playback.requested' -and $mode -eq 'test')) {
      $candidates.Add([ordered]@{
        id = [int]$id
        event = $eventName
        correlationId = $correlationId
      })
    }
  }

  if ($candidates.Count -eq 0) {
    return $null
  }

  return $candidates[0]
}

function Get-CorrelationReport([string]$BaseUrl, [string]$CorrelationId) {
  if ([string]::IsNullOrWhiteSpace($CorrelationId)) {
    return $null
  }

  try {
    return Invoke-RestMethod -Method Get -Uri "$BaseUrl/api/debug/correlation/$CorrelationId"
  } catch {
    return $null
  }
}

function Get-EventNames($Events) {
  $names = New-Object System.Collections.Generic.List[string]
  foreach ($event in @($Events)) {
    if ($null -eq $event) {
      continue
    }

    $name = Get-ObjectProperty -Object $event -Name 'event'
    if (-not [string]::IsNullOrWhiteSpace([string]$name)) {
      $names.Add([string]$name)
    }
  }
  return $names
}

function Count-RecentPlaybackCompleted($Logs, [int]$AfterId, [string]$CorrelationId) {
  $sameCorrelation = 0
  $otherCorrelation = 0

  foreach ($log in @($Logs)) {
    $id = Get-ObjectProperty -Object $log -Name 'id'
    $eventName = [string](Get-ObjectProperty -Object $log -Name 'event')
    if ($null -eq $id -or [int]$id -le $AfterId -or $eventName -ne 'playback.completed') {
      continue
    }

    $envelope = ConvertFrom-JsonSafe -Raw ([string](Get-ObjectProperty -Object $log -Name 'data_json'))
    $eventCorrelationId = [string](Get-ObjectProperty -Object $envelope -Name 'correlationId')
    if ($eventCorrelationId -eq $CorrelationId) {
      $sameCorrelation += 1
    } else {
      $otherCorrelation += 1
    }
  }

  return [ordered]@{
    sameCorrelation = $sameCorrelation
    otherCorrelation = $otherCorrelation
  }
}

$EngineBaseUrl = $EngineBaseUrl.TrimEnd('/')
$AgentBaseUrl = $AgentBaseUrl.TrimEnd('/')
$failureReasons = New-Object System.Collections.Generic.List[string]
$warnings = New-Object System.Collections.Generic.List[string]
$secretInfo = Resolve-AgentSecret -ProvidedSecret $AgentSecret -ProvidedEnvPath $AgentEnvPath
$agentStatus = $null
$triggerResult = $null
$correlationId = $null
$correlationSource = $null

$beforeLogs = Get-RecentLogs -BaseUrl $EngineBaseUrl -Limit 100
$beforeMaxLogId = Get-MaxLogId -Logs $beforeLogs

try {
  if ($Mode -eq 'WalkonTest') {
    $triggerResult = Invoke-RestMethod -Method Post -Uri "$EngineBaseUrl/api/walkon/songs/$SongId/test"
  } else {
    if ([string]::IsNullOrWhiteSpace([string]$secretInfo.secret)) {
      throw "AGENT_SHARED_SECRET was not available for direct /play"
    }

    $correlationId = "manual-direct-play-$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
    $correlationSource = 'generated'
    $body = @{
      filename = $Filename
      telemetry = @{
        source = @{ kind = 'operator'; id = 'manual-direct-play' }
        correlationId = $correlationId
        moduleId = 'validation'
      }
    } | ConvertTo-Json -Depth 8
    $triggerResult = Invoke-RestMethod -Method Post -Uri "$AgentBaseUrl/play" -Headers @{ 'x-agent-secret' = $secretInfo.secret } -ContentType 'application/json' -Body $body
  }
} catch {
  $message = Get-HttpErrorMessage -ErrorRecord $_
  $failureReasons.Add("trigger request failed: $message")
  $triggerResult = [ordered]@{ ok = $false; message = $message }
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
    $failureReasons.Add("agent status request failed: $(Get-HttpErrorMessage -ErrorRecord $_)")
  }
}

$afterLogs = Get-RecentLogs -BaseUrl $EngineBaseUrl -Limit 250
if ($Mode -eq 'WalkonTest') {
  $found = Find-WalkonCorrelation -Logs $afterLogs -AfterId $beforeMaxLogId
  if ($null -ne $found) {
    $correlationId = [string]$found.correlationId
    $correlationSource = "walkon-log:$($found.event)"
  }
}

if ([string]::IsNullOrWhiteSpace($correlationId)) {
  $failureReasons.Add('could not determine playback correlationId')
}

$correlationReport = Get-CorrelationReport -BaseUrl $EngineBaseUrl -CorrelationId $correlationId
$events = @()
if ($null -ne $correlationReport) {
  $events = @($correlationReport.events)
} elseif (-not [string]::IsNullOrWhiteSpace($correlationId)) {
  $failureReasons.Add('correlation report was unavailable')
}

$eventNames = @(Get-EventNames -Events $events)
$playbackEvents = @($eventNames | Where-Object { $_ -like 'playback.*' })
$playbackCompleted = @($eventNames).Contains('playback.completed')
$recentCompletionCounts = Count-RecentPlaybackCompleted -Logs $afterLogs -AfterId $beforeMaxLogId -CorrelationId $correlationId

if ($events.Count -eq 0) {
  $failureReasons.Add('correlation contains no engine events')
}

if (-not $playbackCompleted) {
  $failureReasons.Add('playback.completed was not observed for the playback correlation')
}

$agentData = Get-ObjectProperty -Object $agentStatus -Name 'data'
$audioCommandAvailable = Get-ObjectProperty -Object $agentData -Name 'audioCommandAvailable'
$playing = Get-ObjectProperty -Object $agentData -Name 'playing'
$currentFile = Get-ObjectProperty -Object $agentData -Name 'currentFile'
$queueLength = Get-ObjectProperty -Object $agentData -Name 'queueLength'
if ($audioCommandAvailable -eq $false) {
  $failureReasons.Add('agent audio command is not available')
}

$result = [ordered]@{
  ok = $failureReasons.Count -eq 0
  engineBaseUrl = $EngineBaseUrl
  agentBaseUrl = $AgentBaseUrl
  mode = $Mode
  songId = if ($Mode -eq 'WalkonTest') { $SongId } else { $null }
  filename = if ($Mode -eq 'AgentPlay') { $Filename } else { $null }
  delaySeconds = $DelaySeconds
  agentEnvPathUsed = $secretInfo.path
  beforeMaxLogId = $beforeMaxLogId
  triggerResult = $triggerResult
  correlationId = $correlationId
  correlationSource = $correlationSource
  eventCount = $events.Count
  eventNames = @($eventNames)
  playbackEvents = @($playbackEvents)
  playbackCompleted = $playbackCompleted
  recentPlaybackCompleted = $recentCompletionCounts
  agentStatusOk = (Get-ObjectProperty -Object $agentStatus -Name 'ok')
  audioCommandAvailable = $audioCommandAvailable
  playing = $playing
  currentFile = $currentFile
  queueLength = $queueLength
  warnings = @($warnings)
  failureReason = if ($failureReasons.Count -gt 0) { $failureReasons -join '; ' } else { $null }
}

$result | ConvertTo-Json -Depth 12 -Compress

if ($failureReasons.Count -gt 0) {
  exit 1
}
