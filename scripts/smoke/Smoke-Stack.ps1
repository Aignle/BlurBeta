param(
  [string]$EngineBaseUrl = "http://127.0.0.1:4310",
  [string]$AgentBaseUrl = "http://127.0.0.1:4311",
  [string]$AgentSecret = "change-me",
  [string]$TestFilename = "",
  [switch]$StartSession
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Step([string]$msg) { Write-Host "[smoke] $msg" }

$headers = @{ "x-agent-secret" = $AgentSecret }

Step "Checking agent /ping..."
$ping = Invoke-RestMethod -Method Get -Uri "$AgentBaseUrl/ping" -Headers $headers
$ping | ConvertTo-Json -Depth 6 | Write-Host

Step "Checking agent /status..."
$status = Invoke-RestMethod -Method Get -Uri "$AgentBaseUrl/status" -Headers $headers
$status | ConvertTo-Json -Depth 6 | Write-Host

if ($StartSession) {
  Step "Starting engine session..."
  Invoke-RestMethod -Method Post -Uri "$EngineBaseUrl/api/session/start" | Out-Null
}

Step "Fetching engine session status..."
$sess = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/session"
$sess | ConvertTo-Json -Depth 6 | Write-Host

if ($TestFilename -ne "") {
  Step "Running /test preemption path for '$TestFilename'..."
  $testBody = @{ filename = $TestFilename } | ConvertTo-Json
  $testResult = Invoke-RestMethod -Method Post -Uri "$AgentBaseUrl/test" -Headers $headers -ContentType "application/json" -Body $testBody
  $testResult | ConvertTo-Json -Depth 6 | Write-Host
}

Step "Fetching recent engine logs..."
$logs = Invoke-RestMethod -Method Get -Uri "$EngineBaseUrl/api/logs?module=engine&limit=50"
$logs | ConvertTo-Json -Depth 6 | Write-Host

Step "Smoke complete."
