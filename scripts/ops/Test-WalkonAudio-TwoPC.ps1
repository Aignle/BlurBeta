param(
  [string]$EngineBaseUrl = "http://10.0.0.114:4310",
  [string]$AgentBaseUrl = "http://10.0.0.56:4311",
  [int]$SongId = 1,
  [int]$DelaySeconds = 3,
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

$EngineBaseUrl = $EngineBaseUrl.TrimEnd('/')
$AgentBaseUrl = $AgentBaseUrl.TrimEnd('/')

$repoRoot = Get-RepoRoot
$defaultAgentEnvPath = Join-Path $repoRoot 'release\agent-oneclick\.env'
$agentEnvPathUsed = $null

if ([string]::IsNullOrWhiteSpace($AgentSecret)) {
  $candidatePaths = @()
  if (-not [string]::IsNullOrWhiteSpace($AgentEnvPath)) {
    $candidatePaths += $AgentEnvPath
  }
  $candidatePaths += $defaultAgentEnvPath

  foreach ($candidatePath in $candidatePaths) {
    $candidateSecret = Get-EnvValue -Path $candidatePath -Name 'AGENT_SHARED_SECRET'
    if (-not [string]::IsNullOrWhiteSpace($candidateSecret)) {
      $AgentSecret = $candidateSecret
      $agentEnvPathUsed = $candidatePath
      break
    }
  }
}

$failureReasons = New-Object System.Collections.Generic.List[string]
$testRequest = $null
$agentStatus = $null

try {
  $testRequest = Invoke-RestMethod -Method Post -Uri "$EngineBaseUrl/api/walkon/songs/$SongId/test"
  if ((Get-ObjectProperty -Object $testRequest -Name 'ok') -eq $false) {
    $failureReasons.Add('walk-on test request returned ok=false')
  }
} catch {
  $message = Get-HttpErrorMessage -ErrorRecord $_
  $failureReasons.Add("walk-on test request failed: $message")
  $testRequest = [ordered]@{
    ok = $false
    message = $message
  }
}

if ($DelaySeconds -gt 0) {
  Start-Sleep -Seconds $DelaySeconds
}

if ([string]::IsNullOrWhiteSpace($AgentSecret)) {
  $failureReasons.Add("agent secret was not provided and could not be read from $defaultAgentEnvPath")
  $agentStatus = [ordered]@{
    ok = $false
    message = 'missing agent secret'
  }
} else {
  try {
    $headers = @{ 'x-agent-secret' = $AgentSecret }
    $agentStatus = Invoke-RestMethod -Method Get -Uri "$AgentBaseUrl/status" -Headers $headers
    if ((Get-ObjectProperty -Object $agentStatus -Name 'ok') -eq $false) {
      $failureReasons.Add('agent status returned ok=false')
    }
  } catch {
    $message = Get-HttpErrorMessage -ErrorRecord $_
    $failureReasons.Add("agent status request failed: $message")
    $agentStatus = [ordered]@{
      ok = $false
      message = $message
    }
  }
}

$agentStatusData = Get-ObjectProperty -Object $agentStatus -Name 'data'
$audioCommandAvailable = Get-ObjectProperty -Object $agentStatusData -Name 'audioCommandAvailable'
$currentFile = Get-ObjectProperty -Object $agentStatusData -Name 'currentFile'
$playing = Get-ObjectProperty -Object $agentStatusData -Name 'playing'
$queueLength = Get-ObjectProperty -Object $agentStatusData -Name 'queueLength'
$audioCommandMessage = Get-ObjectProperty -Object $agentStatusData -Name 'audioCommandMessage'

if ($audioCommandAvailable -eq $false) {
  $reason = 'agent audio command is not available'
  if (-not [string]::IsNullOrWhiteSpace($audioCommandMessage)) {
    $reason = "${reason}: $audioCommandMessage"
  }
  $failureReasons.Add($reason)
}

$result = [ordered]@{
  engineBaseUrl = $EngineBaseUrl
  agentBaseUrl = $AgentBaseUrl
  songId = $SongId
  delaySeconds = $DelaySeconds
  agentEnvPathUsed = $agentEnvPathUsed
  testRequest = $testRequest
  agentStatus = $agentStatus
  audioCommandAvailable = $audioCommandAvailable
  currentFile = $currentFile
  playing = $playing
  queueLength = $queueLength
  failureReason = if ($failureReasons.Count -gt 0) { $failureReasons -join '; ' } else { $null }
}

$result | ConvertTo-Json -Depth 10 -Compress

if ($failureReasons.Count -gt 0) {
  exit 1
}
