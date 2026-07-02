param(
  [string]$BridgeBaseUrl = "http://127.0.0.1:45900",
  [int]$WaitSeconds = 31
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$BridgeBaseUrl = $BridgeBaseUrl.TrimEnd('/')

function Invoke-BridgePost([string]$Path, [hashtable]$Body) {
  Invoke-RestMethod -Method Post -Uri "$BridgeBaseUrl$Path" -ContentType "application/json" -Body ($Body | ConvertTo-Json -Compress)
}

$steps = [ordered]@{}
$steps.initialStatus = Invoke-RestMethod -Method Get -Uri "$BridgeBaseUrl/status"
$steps.reset = Invoke-BridgePost "/reset" @{}
$steps.follow = Invoke-BridgePost "/event" @{ type = "follow" }
$steps.like = Invoke-BridgePost "/event" @{ type = "like" }
$steps.galaxy = Invoke-BridgePost "/event" @{ type = "gift"; giftName = "Galaxy"; count = 1 }

if ($WaitSeconds -gt 0) {
  Start-Sleep -Seconds $WaitSeconds
}

$steps.afterWait = Invoke-RestMethod -Method Get -Uri "$BridgeBaseUrl/status"

$summary = [ordered]@{
  ok = $true
  bridgeBaseUrl = $BridgeBaseUrl
  waitSeconds = $WaitSeconds
  initialStage = $steps.initialStatus.mappedStage
  afterFollowScore = $steps.follow.state.deg_score
  afterLikeScore = $steps.like.state.deg_score
  galaxyScore = $steps.galaxy.state.deg_score
  galaxyActive = $steps.galaxy.state.galaxy_active
  afterWaitScore = $steps.afterWait.state.deg_score
  afterWaitGalaxyActive = $steps.afterWait.state.galaxy_active
  afterWaitStage = $steps.afterWait.mappedStage
  steps = $steps
}

$summary | ConvertTo-Json -Depth 12
