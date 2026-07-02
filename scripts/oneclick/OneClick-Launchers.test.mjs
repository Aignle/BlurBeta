import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const launcherNames = [
  'Check-TwoPC-System.cmd',
  'Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd',
  'Go-Live-Blur.cmd',
  'Panic-Reset.cmd',
  'Run-GalaxyAudioCompletion.cmd',
  'Set-Mode-Blur.cmd',
  'Set-Mode-Fortnite.cmd',
  'Set-Mode-Minecraft.cmd',
  'Set-Mode-Off.cmd',
  'Start-Blur-Beta.cmd',
  'Start-Blur-Beta-LAN.cmd',
  'Start-Simple-LiveTap-Blur-Flip.cmd',
  'Start-BlurBridge.cmd',
  'Start-BlurOverlay.cmd',
  'Start-GamingAgent.cmd',
  'Start-StreamingEngine.cmd',
  'Standby-Blur.cmd',
  'Stop-Blur-Beta.cmd',
  'Test-BlurBridge-Beta.cmd',
  'TikTok-Live-Observe-Check.cmd',
];

const sources = Object.fromEntries(
  launcherNames.map((name) => [
    name,
    readFileSync(new URL(`./${name}`, import.meta.url), 'utf8'),
  ])
);

describe('one-click launchers', () => {
  it('resolve the repo from the launcher folder', () => {
    for (const source of Object.values(sources)) {
      expect(source).toContain('set "REPO_ROOT=%~dp0..\\.."');
    }
  });

  it('use existing safe helper scripts and npm scripts', () => {
    expect(sources['Start-StreamingEngine.cmd']).toContain('npm run start:engine');
    expect(sources['Start-GamingAgent.cmd']).toContain('release\\agent-oneclick');
    expect(sources['Start-GamingAgent.cmd']).toContain('Start-Agent.cmd');
    expect(sources['Start-BlurBridge.cmd']).toContain('BlurOverlayBridge.mjs');
    expect(sources['Start-BlurOverlay.cmd']).toContain('BlurScreenOverlay.exe');
    expect(sources['Test-BlurBridge-Beta.cmd']).toContain('Test-BlurBridge-Beta.ps1');
    expect(sources['Go-Live-Blur.cmd']).toContain('/go-live');
    expect(sources['Standby-Blur.cmd']).toContain('/standby');
    expect(sources['Stop-Blur-Beta.cmd']).toContain('Stop-BlurBeta.ps1');
    expect(sources['Set-Mode-Blur.cmd']).toContain('/mode/blur');
    expect(sources['Set-Mode-Fortnite.cmd']).toContain('/mode/fortnite_action_wheel');
    expect(sources['Set-Mode-Minecraft.cmd']).toContain('/mode/minecraft_roulette');
    expect(sources['Set-Mode-Off.cmd']).toContain('/mode/off');
    expect(sources['Start-Blur-Beta.cmd']).toContain('Start-BlurBeta.ps1');
    expect(sources['Start-Blur-Beta-LAN.cmd']).toContain('BLUR_BRIDGE_HOST=0.0.0.0');
    expect(sources['Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd']).toContain('CheckSimpleLiveTapBlurFlipBetaReady.mjs');
    expect(sources['Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd']).toContain('Default run is read-only');
    expect(sources['Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd']).toContain('--armed-synthetic');
    expect(sources['Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd']).not.toContain('SERIAL_DRY_RUN=0');
    expect(sources['Start-Simple-LiveTap-Blur-Flip.cmd']).toContain('Simple LiveTap Blur + Flip beta start');
    expect(sources['Start-Simple-LiveTap-Blur-Flip.cmd']).toContain('set "TIKTOK_SOURCE_MODE=custom_primary"');
    expect(sources['Start-Simple-LiveTap-Blur-Flip.cmd']).toContain('set "BLUR_TIKTOK_ENABLED=1"');
    expect(sources['Start-Simple-LiveTap-Blur-Flip.cmd']).toContain('set "BLUR_TIKTOK_MODE=active"');
    expect(sources['Start-Simple-LiveTap-Blur-Flip.cmd']).toContain('set "BLUR_TIKFINITY_FALLBACK_ENABLED=0"');
    expect(sources['Start-Simple-LiveTap-Blur-Flip.cmd']).toContain('set "BLUR_SIMPLE_LIVETAP_ENABLED=1"');
    expect(sources['Start-Simple-LiveTap-Blur-Flip.cmd']).toContain('Set BLUR_TIKTOK_USERNAMES to Evan');
    expect(sources['Start-Simple-LiveTap-Blur-Flip.cmd']).toContain('Stop-BlurBeta.ps1');
    expect(sources['Start-Simple-LiveTap-Blur-Flip.cmd']).not.toContain('kw_dabe');
    expect(sources['Start-Simple-LiveTap-Blur-Flip.cmd']).not.toContain('wild_dabe');
    expect(sources['Start-Simple-LiveTap-Blur-Flip.cmd']).not.toContain('SERIAL_DRY_RUN=0');
    expect(sources['Start-Blur-Beta.cmd']).toContain('start "SIE Blur Beta" /min');
    expect(sources['Start-Blur-Beta-LAN.cmd']).toContain('start "SIE Blur Beta LAN" /min');
    expect(sources['Start-Blur-Beta.cmd']).toContain('-MinimizeHelperWindows');
    expect(sources['Start-Blur-Beta-LAN.cmd']).toContain('-MinimizeHelperWindows');
    expect(sources['Check-TwoPC-System.cmd']).toContain('Check-StreamSystem-TwoPC.ps1');
    expect(sources['Run-GalaxyAudioCompletion.cmd']).toContain('Test-GalaxyAudioCompletion-TwoPC.ps1');
    expect(sources['TikTok-Live-Observe-Check.cmd']).toContain('npm run tiktok:live-check');
    expect(sources['Panic-Reset.cmd']).toContain('Panic-Reset-TwoPC.ps1');
  });

  it('default to the current two-PC URLs where relevant', () => {
    for (const name of [
      'Check-TwoPC-System.cmd',
      'Run-GalaxyAudioCompletion.cmd',
      'TikTok-Live-Observe-Check.cmd',
      'Panic-Reset.cmd',
    ]) {
      expect(sources[name]).toContain('http://10.0.0.114:4310');
    }

    for (const name of ['Check-TwoPC-System.cmd', 'Run-GalaxyAudioCompletion.cmd']) {
      expect(sources[name]).toContain('http://10.0.0.56:4311');
    }
  });

  it('preserve live safety guardrails', () => {
    for (const source of Object.values(sources)) {
      expect(source).not.toContain('/api/operator/live-tiktok/arm');
      expect(source).not.toContain('SERIAL_DRY_RUN=0');
      expect(source).not.toContain('Enter-PSSession');
      expect(source).not.toContain('Invoke-Command');
    }
  });
});
