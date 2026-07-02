param(
  [string]$EngineBaseUrl = "http://10.0.0.114:4310",
  [string]$AgentBaseUrl = "http://10.0.0.56:4311",
  [string]$EnvPath = ".env",
  [string]$AgentSecret = ""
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

function Invoke-JsonGet([string]$Uri, $Headers = $null) {
  try {
    if ($null -ne $Headers) {
      $value = Invoke-RestMethod -Method Get -Uri $Uri -Headers $Headers
    } else {
      $value = Invoke-RestMethod -Method Get -Uri $Uri
    }

    return [ordered]@{
      ok = $true
      value = $value
      error = $null
    }
  } catch {
    return [ordered]@{
      ok = $false
      value = $null
      error = Get-HttpErrorMessage -ErrorRecord $_
    }
  }
}

$EngineBaseUrl = $EngineBaseUrl.TrimEnd('/')
$AgentBaseUrl = $AgentBaseUrl.TrimEnd('/')
$resolvedEnvPath = Resolve-LocalPath -Path $EnvPath
$secret = $AgentSecret
if ([string]::IsNullOrWhiteSpace($secret)) {
  $secret = Get-EnvValue -Path $resolvedEnvPath -Name 'AGENT_SHARED_SECRET'
}

$agentHeaders = $null
if (-not [string]::IsNullOrWhiteSpace($secret)) {
  $agentHeaders = @{ 'x-agent-secret' = $secret }
}

$gitStatus = $null
try {
  $gitStatus = @(& git status --short)
} catch {
  $gitStatus = @("git status failed: $($_.Exception.Message)")
}

$result = [ordered]@{
  ok = $true
  engineBaseUrl = $EngineBaseUrl
  agentBaseUrl = $AgentBaseUrl
  envPath = $resolvedEnvPath
  generatedAt = [DateTimeOffset]::UtcNow.ToString('o')
  engine = [ordered]@{
    preflight = Invoke-JsonGet -Uri "$EngineBaseUrl/api/preflight"
    readiness = Invoke-JsonGet -Uri "$EngineBaseUrl/api/operator/readiness"
    rehearsalReadiness = Invoke-JsonGet -Uri "$EngineBaseUrl/api/operator/rehearsal-readiness"
    liveTikTokStatus = Invoke-JsonGet -Uri "$EngineBaseUrl/api/operator/live-tiktok/status"
    connectors = Invoke-JsonGet -Uri "$EngineBaseUrl/api/connectors"
    curseState = Invoke-JsonGet -Uri "$EngineBaseUrl/api/curse/state"
    recentLogs = Invoke-JsonGet -Uri "$EngineBaseUrl/api/logs?limit=50"
  }
  agent = [ordered]@{
    status = if ($null -ne $agentHeaders) { Invoke-JsonGet -Uri "$AgentBaseUrl/status" -Headers $agentHeaders } else { [ordered]@{ ok = $false; value = $null; error = 'AGENT_SHARED_SECRET unavailable' } }
    ping = if ($null -ne $agentHeaders) { Invoke-JsonGet -Uri "$AgentBaseUrl/ping" -Headers $agentHeaders } else { [ordered]@{ ok = $false; value = $null; error = 'AGENT_SHARED_SECRET unavailable' } }
  }
  git = [ordered]@{
    statusShort = @($gitStatus)
  }
}

$result | ConvertTo-Json -Depth 16 -Compress
