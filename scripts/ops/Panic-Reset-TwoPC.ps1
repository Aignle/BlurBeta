param(
  [string]$EngineBaseUrl = "http://10.0.0.114:4310",
  [string]$AgentBaseUrl = "http://10.0.0.56:4311",
  [int]$DelaySeconds = 1,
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
$failureReasons = New-Object System.Collections.Generic.List[string]
$warnings = New-Object System.Collections.Generic.List[string]
$resetResult = $null
$readiness = $null
$curseState = $null
$agentStatus = $null

try {
  $resetResult = Invoke-RestMethod -Method Post -Uri "$EngineBaseUrl/api/system/panic-reset" -Headers @{ Accept = 'application/json' }
} catch {
  $message = Get-HttpErrorMessage -ErrorRecord $_
  $failureReasons.Add("panic reset request failed: $message")
}

if ($DelaySeconds -gt 0) {
  Start-Sleep -Seconds $DelaySeconds
}

try {
  $readiness = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/operator/readiness"
} catch {
  $warnings.Add("readiness request failed after reset: $(Get-HttpErrorMessage -ErrorRecord $_)")
}

try {
  $curseState = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/curse/state"
} catch {
  $warnings.Add("curse state request failed after reset: $(Get-HttpErrorMessage -ErrorRecord $_)")
}

if ([string]::IsNullOrWhiteSpace([string]$secretInfo.secret)) {
  $warnings.Add('agent status skipped because AGENT_SHARED_SECRET was not available')
} else {
  try {
    $agentStatus = Invoke-RestMethod -Method Get -Uri "$AgentBaseUrl/status" -Headers @{ 'x-agent-secret' = $secretInfo.secret }
  } catch {
    $warnings.Add("agent status request failed after reset: $(Get-HttpErrorMessage -ErrorRecord $_)")
  }
}

$resetFailures = @(Get-ObjectProperty -Object $resetResult -Name 'failures')
if ($resetFailures.Count -gt 0) {
  $failureReasons.Add("panic reset reported failures: $($resetFailures.Count)")
}

$activeCurses = @(Get-ObjectProperty -Object $curseState -Name 'activeCurses')
if ($activeCurses.Count -gt 0) {
  $failureReasons.Add("active curses remain after panic reset: $($activeCurses.Count)")
}

$agentStatusData = Get-ObjectProperty -Object $agentStatus -Name 'data'
$playing = Get-ObjectProperty -Object $agentStatusData -Name 'playing'
$queueLength = Get-ObjectProperty -Object $agentStatusData -Name 'queueLength'

$liveGate = Get-ObjectProperty -Object $readiness -Name 'liveTikTokGate'
$liveTikTokCanTriggerCurse = Get-ObjectProperty -Object $liveGate -Name 'liveTikTokCanTriggerCurse'
if ($liveTikTokCanTriggerCurse -eq $true) {
  $failureReasons.Add('live TikTok can trigger curse after panic reset')
}

$serial = Get-ObjectProperty -Object $readiness -Name 'connectors'
$serial = Get-ObjectProperty -Object $serial -Name 'serial'
$serialMode = Get-ObjectProperty -Object $serial -Name 'mode'
if ($serialMode -eq 'live') {
  $failureReasons.Add('serial connector is live after panic reset')
}

$result = [ordered]@{
  ok = $failureReasons.Count -eq 0
  engineBaseUrl = $EngineBaseUrl
  agentBaseUrl = $AgentBaseUrl
  reset = $resetResult
  correlationId = Get-ObjectProperty -Object $resetResult -Name 'correlationId'
  resetFailureCount = $resetFailures.Count
  activeCurseCount = $activeCurses.Count
  liveTikTokCanTriggerCurse = $liveTikTokCanTriggerCurse
  serialMode = $serialMode
  agentEnvPathUsed = $secretInfo.path
  agentPlaying = $playing
  agentQueueLength = $queueLength
  warnings = @($warnings)
  failureReason = if ($failureReasons.Count -gt 0) { $failureReasons -join '; ' } else { $null }
}

$result | ConvertTo-Json -Depth 12 -Compress

if ($failureReasons.Count -gt 0) {
  exit 1
}
