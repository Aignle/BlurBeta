param(
  [string]$BridgeBaseUrl = "http://127.0.0.1:45900",
  [string]$PublicBridgeBaseUrl = "",
  [string]$OverlayExePath = "",
  [int]$WaitSeconds = 10,
  [ValidateSet("blur", "standby")]
  [string]$InitialMode = "blur",
  [switch]$EnableHotkeys,
  [switch]$MinimizeHelperWindows
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$BridgeBaseUrl = $BridgeBaseUrl.TrimEnd('/')
$PublicBridgeBaseUrl = $PublicBridgeBaseUrl.TrimEnd('/')

if (-not $OverlayExePath) {
  $OverlayExePath = Join-Path $repoRoot 'Blur screen\bin\Debug\BlurScreenOverlay.exe'
}

function Get-DisplayBaseUrl([string]$BridgeBaseUrl) {
  if (($env:BLUR_BRIDGE_HOST -eq '0.0.0.0') -or ($env:BLUR_BRIDGE_HOST -eq '*')) {
    try {
      $uri = [Uri]$BridgeBaseUrl
      $lanIp = Get-NetIPAddress -AddressFamily IPv4 |
        Where-Object {
          $_.IPAddress -ne '127.0.0.1' -and
          $_.IPAddress -notlike '169.254.*' -and
          $_.InterfaceAlias -notmatch 'Loopback|vEthernet|Virtual|VMware|VirtualBox'
        } |
        Select-Object -First 1 -ExpandProperty IPAddress

      if ($lanIp) {
        return "$($uri.Scheme)://$lanIp`:$($uri.Port)"
      }
    } catch {
      return $BridgeBaseUrl
    }
  }

  return $BridgeBaseUrl
}

if (-not (Test-Path $OverlayExePath)) {
  throw "Blur overlay executable not found: $OverlayExePath"
}

Write-Host "[blur-beta] Starting blur overlay..."
Write-Host "[blur-beta] $OverlayExePath"
Start-Process -FilePath $OverlayExePath | Out-Null

Write-Host "[blur-beta] Starting blur bridge in a new window..."
$bridgeCommand = "cd /d `"$repoRoot`" && node .\scripts\ops\BlurOverlayBridge.mjs"
$helperWindowStyle = if ($MinimizeHelperWindows) { "Minimized" } else { "Normal" }
Start-Process -FilePath "cmd.exe" -ArgumentList "/k", $bridgeCommand -WorkingDirectory $repoRoot -WindowStyle $helperWindowStyle | Out-Null

Write-Host "[blur-beta] Waiting for bridge at $BridgeBaseUrl/status ..."
$deadline = (Get-Date).AddSeconds($WaitSeconds)
$ready = $false
while ((Get-Date) -lt $deadline) {
  try {
    Invoke-RestMethod -Method Get -Uri "$BridgeBaseUrl/status" | Out-Null
    $ready = $true
    break
  } catch {
    Start-Sleep -Milliseconds 500
  }
}

if (-not $ready) {
  throw "Blur bridge did not respond within $WaitSeconds seconds. Check the bridge window for errors."
}

if ($InitialMode -eq "standby") {
  Write-Host "[blur-beta] Setting bridge to standby clear mode..."
  $mode = Invoke-RestMethod -Method Post -Uri "$BridgeBaseUrl/standby"
} else {
  Write-Host "[blur-beta] Setting bridge mode to blur..."
  $mode = Invoke-RestMethod -Method Post -Uri "$BridgeBaseUrl/mode/blur"
}

$displayBaseUrl = if ($PublicBridgeBaseUrl) { $PublicBridgeBaseUrl } else { Get-DisplayBaseUrl -BridgeBaseUrl $BridgeBaseUrl }

if ($EnableHotkeys) {
  Write-Host "[blur-beta] Starting bridge hotkeys: F4 = go live, F3 = standby clear..."
  $hotkeyScript = Join-Path $repoRoot 'scripts\ops\BlurBridgeHotkeys.ps1'
  Start-Process -FilePath "powershell.exe" -ArgumentList "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$hotkeyScript`"", "-BridgeBaseUrl", "`"$BridgeBaseUrl`"" -WorkingDirectory $repoRoot -WindowStyle $helperWindowStyle | Out-Null
}

Write-Host "[blur-beta] Ready. TikFinity Trigger WebHook can use:"
Write-Host "[blur-beta]   $displayBaseUrl/event?type=follow"
Write-Host "[blur-beta]   $displayBaseUrl/event?type=like"
Write-Host "[blur-beta]   $displayBaseUrl/event?type=gift&giftName=<TikFinityGiftName>&count=<TikFinityCount>"
Write-Host "[blur-beta] Galaxy test URL:"
Write-Host "[blur-beta]   $displayBaseUrl/event?type=gift&giftName=Galaxy&count=1"
Write-Host "[blur-beta] Curse meter browser source:"
Write-Host "[blur-beta]   $displayBaseUrl/meter.html"
Write-Host "[blur-beta] Standby/go-live controls:"
Write-Host "[blur-beta]   POST $displayBaseUrl/standby"
Write-Host "[blur-beta]   POST $displayBaseUrl/go-live"
if ($EnableHotkeys) {
  Write-Host "[blur-beta]   F4 = go live / F3 = standby clear"
  Write-Host "[blur-beta]   fallback launchers: scripts\oneclick\Go-Live-Blur.cmd and scripts\oneclick\Standby-Blur.cmd"
}

[ordered]@{
  ok = $true
  bridgeBaseUrl = $BridgeBaseUrl
  publicBridgeBaseUrl = $displayBaseUrl
  overlayExePath = $OverlayExePath
  mode = $mode.mode
  streamActive = $mode.streamActive
  status = Invoke-RestMethod -Method Get -Uri "$BridgeBaseUrl/status"
} | ConvertTo-Json -Depth 10
