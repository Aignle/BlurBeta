param(
  [string]$EngineEnvPath = ".env",
  [string]$AgentEnvPath = "release\agent-oneclick\.env"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-RepoRoot {
  return (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
}

function Resolve-EnvPath([string]$Path) {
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

function Get-Sha256([string]$Value) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($Value)
    $hashBytes = $sha.ComputeHash($bytes)
    return (($hashBytes | ForEach-Object { $_.ToString('x2') }) -join '')
  } finally {
    $sha.Dispose()
  }
}

function Get-SecretSummary([string]$Path) {
  $secret = Get-EnvValue -Path $Path -Name 'AGENT_EVENT_SECRET'
  if ([string]::IsNullOrWhiteSpace($secret)) {
    return [ordered]@{
      path = $Path
      present = $false
      length = 0
      sha256 = $null
      sha256Prefix = $null
    }
  }

  $hash = Get-Sha256 -Value $secret
  return [ordered]@{
    path = $Path
    present = $true
    length = $secret.Length
    sha256 = $hash
    sha256Prefix = $hash.Substring(0, 12)
  }
}

$resolvedEngineEnvPath = Resolve-EnvPath -Path $EngineEnvPath
$resolvedAgentEnvPath = Resolve-EnvPath -Path $AgentEnvPath

$engine = Get-SecretSummary -Path $resolvedEngineEnvPath
$agent = Get-SecretSummary -Path $resolvedAgentEnvPath
$failureReasons = New-Object System.Collections.Generic.List[string]

if (-not $engine.present) {
  $failureReasons.Add('engine AGENT_EVENT_SECRET is missing')
}

if (-not $agent.present) {
  $failureReasons.Add('agent AGENT_EVENT_SECRET is missing')
}

$match = $false
if ($engine.present -and $agent.present) {
  $match = $engine.sha256 -eq $agent.sha256
  if (-not $match) {
    $failureReasons.Add('AGENT_EVENT_SECRET hashes do not match')
  }
}

$result = [ordered]@{
  ok = $failureReasons.Count -eq 0
  match = $match
  engine = $engine
  agent = $agent
  failureReason = if ($failureReasons.Count -gt 0) { $failureReasons -join '; ' } else { $null }
}

$result | ConvertTo-Json -Depth 8 -Compress

if ($failureReasons.Count -gt 0) {
  exit 1
}
