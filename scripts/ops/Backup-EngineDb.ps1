param(
  [string]$DbPath = ".\data\engine.sqlite",
  [string]$OutputRoot = ".\backups\db"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Step([string]$msg) {
  Write-Host "[db-backup] $msg"
}

$dbResolved = Resolve-Path $DbPath -ErrorAction SilentlyContinue
if (-not $dbResolved) { throw "DB file not found: $DbPath" }
$dbFile = $dbResolved.Path

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$destDir = Join-Path $OutputRoot $stamp
New-Item -ItemType Directory -Force -Path $destDir | Out-Null

Write-Step "Copying sqlite files..."
$baseName = [System.IO.Path]::GetFileName($dbFile)
Copy-Item -Force $dbFile (Join-Path $destDir $baseName)
if (Test-Path "$dbFile-wal") { Copy-Item -Force "$dbFile-wal" (Join-Path $destDir "$baseName-wal") }
if (Test-Path "$dbFile-shm") { Copy-Item -Force "$dbFile-shm" (Join-Path $destDir "$baseName-shm") }

Write-Step "Backup complete: $destDir"
