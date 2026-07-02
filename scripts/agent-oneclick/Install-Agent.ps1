param(
  [switch]$StartAfterInstall = $true
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Step([string]$msg) {
  Write-Host "[agent-install] $msg"
}

function Get-EnvValue([string]$path, [string]$key, [string]$default = '') {
  if (!(Test-Path $path)) { return $default }
  $line = Get-Content $path | Where-Object { $_ -match "^$key=" } | Select-Object -First 1
  if (-not $line) { return $default }
  return ($line -split '=', 2)[1]
}

$bundleRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $bundleRoot

Write-Step "Checking Node.js..."
$nodeVersionRaw = node -v
if (-not $nodeVersionRaw) { throw "Node.js is required (v20+)." }
$nodeMajor = [int]($nodeVersionRaw.TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 20) { throw "Node.js v20+ required. Found $nodeVersionRaw" }

if (!(Test-Path '.env')) {
  if (!(Test-Path '.env.template')) { throw ".env.template missing from bundle." }
  Copy-Item -Force '.env.template' '.env'
  Write-Step "Created .env from template. Update STREAMING_PC_LAN_IP and secrets before first run."
}

Write-Step "Installing runtime dependencies..."
npm install --omit=dev | Out-Host

$audioDir = Get-EnvValue '.env' 'WALKON_AUDIO_DIR' 'C:/StreamAudio/walkons'
if (!(Test-Path $audioDir)) {
  New-Item -ItemType Directory -Force -Path $audioDir | Out-Null
  Write-Step "Created audio directory: $audioDir"
}

$agentPort = Get-EnvValue '.env' 'AGENT_PORT' '4311'
try {
  $isAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).
    IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if ($isAdmin -and (Get-Command New-NetFirewallRule -ErrorAction SilentlyContinue)) {
    $ruleName = "SIE Agent Port $agentPort"
    if (-not (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue)) {
      New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $agentPort -ErrorAction Stop | Out-Null
      Write-Step "Added firewall rule for TCP $agentPort"
    }
  } elseif (-not $isAdmin) {
    Write-Step "Firewall rule skipped (run as Administrator to auto-configure firewall)."
  }
} catch {
  Write-Step "Firewall rule could not be created automatically (run PowerShell as Administrator if needed)."
}

if (-not (Get-Command ffplay -ErrorAction SilentlyContinue)) {
  Write-Step "WARNING: ffplay not found in PATH. Install FFmpeg or update AGENT_AUDIO_CMD."
}

Write-Step "Install complete."
if ($StartAfterInstall) {
  Write-Step "Starting agent..."
  Start-Process -FilePath "cmd.exe" -ArgumentList "/c Start-Agent.cmd" -WorkingDirectory $bundleRoot
}
