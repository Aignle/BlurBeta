param(
  [string]$BridgeBaseUrl = "http://127.0.0.1:45900",
  [int]$PollMilliseconds = 100
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$BridgeBaseUrl = $BridgeBaseUrl.TrimEnd('/')

Add-Type @"
using System;
using System.Runtime.InteropServices;

public static class BlurBridgeKeyboard {
  [DllImport("user32.dll")]
  public static extern short GetAsyncKeyState(int virtualKeyCode);
}
"@

function Test-KeyDown([int]$VirtualKeyCode) {
  return ([BlurBridgeKeyboard]::GetAsyncKeyState($VirtualKeyCode) -band 0x8000) -ne 0
}

function Invoke-BridgePost([string]$Path, [string]$Label) {
  try {
    $result = Invoke-RestMethod -Method Post -Uri "$BridgeBaseUrl$Path"
    $stage = $result.meter.stage
    $score = $result.meter.score
    Write-Host "[$(Get-Date -Format HH:mm:ss)] $Label ok mode=$($result.mode) score=$score stage=$stage"
  } catch {
    Write-Warning "$Label failed: $($_.Exception.Message)"
  }
}

Write-Host "[blur-hotkeys] Listening for blur bridge hotkeys."
Write-Host "[blur-hotkeys] F4 = go live at configured score. F3 = standby clear."
Write-Host "[blur-hotkeys] Bridge: $BridgeBaseUrl"
Write-Host "[blur-hotkeys] Close this window to stop hotkeys."

$f4WasDown = $false
$f3WasDown = $false

while ($true) {
  $f4Down = Test-KeyDown 0x73
  $f3Down = Test-KeyDown 0x72

  if ($f4Down -and -not $f4WasDown) {
    Invoke-BridgePost -Path "/go-live" -Label "F4 go-live"
  }

  if ($f3Down -and -not $f3WasDown) {
    Invoke-BridgePost -Path "/standby" -Label "F3 standby"
  }

  $f4WasDown = $f4Down
  $f3WasDown = $f3Down
  Start-Sleep -Milliseconds $PollMilliseconds
}
