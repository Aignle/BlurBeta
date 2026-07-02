param(
  [string]$OutputRoot = (Join-Path $PSScriptRoot '..\..\release')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Step([string]$msg) {
  Write-Host "[agent-bundle] $msg"
}

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..')
Set-Location $repoRoot

Write-Step "Building workspace..."
npm run build | Out-Host

$bundleDir = Join-Path $OutputRoot 'agent-oneclick'
$vendorCoreDir = Join-Path $bundleDir 'vendor\core'
$vendorSharedDir = Join-Path $bundleDir 'vendor\shared'

if (Test-Path $bundleDir) {
  Remove-Item -Recurse -Force $bundleDir
}

New-Item -ItemType Directory -Force -Path $bundleDir | Out-Null
New-Item -ItemType Directory -Force -Path $vendorCoreDir | Out-Null
New-Item -ItemType Directory -Force -Path $vendorSharedDir | Out-Null

Write-Step "Copying runtime dist files..."
Copy-Item -Recurse -Force 'apps\agent\dist' (Join-Path $bundleDir 'dist')
Copy-Item -Recurse -Force 'packages\core\dist' (Join-Path $vendorCoreDir 'dist')
Copy-Item -Recurse -Force 'packages\shared\dist' (Join-Path $vendorSharedDir 'dist')

Write-Step "Writing standalone package manifests..."
@'
{
  "name": "sie-agent-runtime",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "dist/index.js",
  "scripts": {
    "start": "node dist/index.js"
  },
  "dependencies": {
    "@sie/core": "file:vendor/core",
    "@sie/shared": "file:vendor/shared",
    "dotenv": "^16.4.5",
    "fastify": "^4.26.0",
    "pino": "^8.19.0",
    "pino-pretty": "^11.0.0"
  }
}
'@ | Set-Content -Encoding UTF8 (Join-Path $bundleDir 'package.json')

@'
{
  "name": "@sie/shared",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "dist/index.js",
  "exports": {
    ".": "./dist/index.js"
  }
}
'@ | Set-Content -Encoding UTF8 (Join-Path $vendorSharedDir 'package.json')

@'
{
  "name": "@sie/core",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "dist/index.js",
  "exports": {
    ".": "./dist/index.js"
  },
  "dependencies": {
    "@sie/shared": "file:../shared",
    "pino": "^8.19.0",
    "pino-pretty": "^11.0.0"
  }
}
'@ | Set-Content -Encoding UTF8 (Join-Path $vendorCoreDir 'package.json')

Write-Step "Writing bundle env template..."
@'
# ----- Agent (Gaming PC) -----
AGENT_HOST=0.0.0.0
AGENT_PORT=4311
AGENT_SHARED_SECRET=change-me-to-match-streaming-pc

# Folder containing walk-on files
WALKON_AUDIO_DIR=C:/StreamAudio/walkons

# Audio player command
AGENT_AUDIO_CMD=ffplay -nodisp -autoexit -loglevel quiet

# Cooldown between starts (seconds)
AGENT_PLAY_COOLDOWN_SECONDS=0

# Agent -> Engine completion callbacks
ENGINE_EVENT_CALLBACK_URL=http://STREAMING_PC_LAN_IP:4310/api/agent/events
AGENT_EVENT_SECRET=change-me-to-match-streaming-pc
'@ | Set-Content -Encoding UTF8 (Join-Path $bundleDir '.env.template')

Copy-Item -Force (Join-Path $PSScriptRoot 'Install-Agent.ps1') (Join-Path $bundleDir 'Install-Agent.ps1')
Copy-Item -Force (Join-Path $PSScriptRoot 'Start-Agent.cmd') (Join-Path $bundleDir 'Start-Agent.cmd')
Copy-Item -Force (Join-Path $PSScriptRoot 'OneClick-Setup-Agent.cmd') (Join-Path $bundleDir 'OneClick-Setup-Agent.cmd')

$zipPath = Join-Path $OutputRoot 'agent-oneclick.zip'
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }

Write-Step "Compressing bundle..."
Compress-Archive -Path (Join-Path $bundleDir '*') -DestinationPath $zipPath

Write-Step "Done."
Write-Host "Bundle folder: $bundleDir"
Write-Host "Bundle zip:    $zipPath"
