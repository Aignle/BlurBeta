import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const helperNames = [
  'Assert-RehearsalPosture-TwoPC.ps1',
  'Check-StreamSystem-TwoPC.ps1',
  'Collect-StreamDiagnostics-TwoPC.ps1',
  'Compare-AgentEventSecret-TwoPC.ps1',
  'Get-CorrelationReport.ps1',
  'Panic-Reset-TwoPC.ps1',
  'Stop-BlurBeta.ps1',
  'Test-AgentPlaybackCompletion-TwoPC.ps1',
  'Test-GalaxyAudioCompletion-TwoPC.ps1',
  'Test-GalaxyRehearsal-TwoPC.ps1',
];

const sources = Object.fromEntries(
  helperNames.map((name) => [
    name,
    readFileSync(new URL(`./${name}`, import.meta.url), 'utf8'),
  ])
);

describe('two-PC ops helper scripts', () => {
  it('default to the current streaming and gaming PC URLs where relevant', () => {
    for (const name of [
      'Assert-RehearsalPosture-TwoPC.ps1',
      'Check-StreamSystem-TwoPC.ps1',
      'Collect-StreamDiagnostics-TwoPC.ps1',
      'Panic-Reset-TwoPC.ps1',
      'Test-AgentPlaybackCompletion-TwoPC.ps1',
      'Test-GalaxyAudioCompletion-TwoPC.ps1',
      'Test-GalaxyRehearsal-TwoPC.ps1',
    ]) {
      expect(sources[name]).toContain('[string]$EngineBaseUrl = "http://10.0.0.114:4310"');
      expect(sources[name]).toContain('[string]$AgentBaseUrl = "http://10.0.0.56:4311"');
    }
    expect(sources['Get-CorrelationReport.ps1']).toContain('[string]$EngineBaseUrl = "http://10.0.0.114:4310"');
    expect(sources['Compare-AgentEventSecret-TwoPC.ps1']).toContain('[string]$EngineEnvPath = ".env"');
    expect(sources['Compare-AgentEventSecret-TwoPC.ps1']).toContain('[string]$AgentEnvPath = "release\\agent-oneclick\\.env"');
  });

  it('use existing HTTP APIs and compact JSON output', () => {
    expect(sources['Check-StreamSystem-TwoPC.ps1']).toContain('/api/operator/readiness');
    expect(sources['Check-StreamSystem-TwoPC.ps1']).toContain('/api/preflight');
    expect(sources['Assert-RehearsalPosture-TwoPC.ps1']).toContain('/api/operator/rehearsal-readiness');
    expect(sources['Assert-RehearsalPosture-TwoPC.ps1']).toContain('/api/operator/live-tiktok/status');
    expect(sources['Assert-RehearsalPosture-TwoPC.ps1']).toContain('/api/preflight');
    expect(sources['Collect-StreamDiagnostics-TwoPC.ps1']).toContain('/api/connectors');
    expect(sources['Collect-StreamDiagnostics-TwoPC.ps1']).toContain('/api/logs?limit=50');
    expect(sources['Collect-StreamDiagnostics-TwoPC.ps1']).toContain('$AgentBaseUrl/status');
    expect(sources['Collect-StreamDiagnostics-TwoPC.ps1']).toContain('$AgentBaseUrl/ping');
    expect(sources['Test-GalaxyRehearsal-TwoPC.ps1']).toContain('/api/rehearsal/galaxy');
    expect(sources['Test-GalaxyAudioCompletion-TwoPC.ps1']).toContain('Assert-RehearsalPosture-TwoPC.ps1');
    expect(sources['Test-GalaxyAudioCompletion-TwoPC.ps1']).toContain('/api/rehearsal/galaxy');
    expect(sources['Test-GalaxyAudioCompletion-TwoPC.ps1']).toContain('/api/debug/correlation/$correlationId');
    expect(sources['Test-GalaxyAudioCompletion-TwoPC.ps1']).toContain('/api/system/panic-reset');
    expect(sources['Test-AgentPlaybackCompletion-TwoPC.ps1']).toContain('/api/walkon/songs/$SongId/test');
    expect(sources['Test-AgentPlaybackCompletion-TwoPC.ps1']).toContain('$AgentBaseUrl/play');
    expect(sources['Test-AgentPlaybackCompletion-TwoPC.ps1']).toContain('/api/logs?limit=$Limit');
    expect(sources['Test-AgentPlaybackCompletion-TwoPC.ps1']).toContain('/api/debug/correlation/$CorrelationId');
    expect(sources['Get-CorrelationReport.ps1']).toContain('/api/debug/correlation/$CorrelationId');
    expect(sources['Panic-Reset-TwoPC.ps1']).toContain('/api/system/panic-reset');
    expect(sources['Stop-BlurBeta.ps1']).toContain('/standby');
    expect(sources['Stop-BlurBeta.ps1']).toContain('bluroverlaybridge.mjs');
    expect(sources['Stop-BlurBeta.ps1']).toContain('blurbridgehotkeys.ps1');
    expect(sources['Stop-BlurBeta.ps1']).toContain('BlurScreenOverlay.exe');
    expect(sources['Compare-AgentEventSecret-TwoPC.ps1']).toContain('AGENT_EVENT_SECRET');
    expect(sources['Compare-AgentEventSecret-TwoPC.ps1']).toContain('sha256Prefix');

    for (const source of Object.values(sources)) {
      expect(source).toContain('ConvertTo-Json');
      expect(source).toContain('-Compress');
      expect(source.trim()).toMatch(/^param\(/);
    }

    for (const name of helperNames.filter((name) => name !== 'Collect-StreamDiagnostics-TwoPC.ps1')) {
      expect(sources[name]).toContain('exit 1');
    }
  });

  it('preserve live safety guardrails', () => {
    for (const source of Object.values(sources)) {
      expect(source).not.toContain('/api/operator/live-tiktok/arm');
      expect(source).not.toContain('SERIAL_DRY_RUN=0');
      expect(source).not.toContain('Enter-PSSession');
      expect(source).not.toContain('Invoke-Command');
    }

    expect(sources['Check-StreamSystem-TwoPC.ps1']).toContain('[string]$ExpectedTikTokMode = "manual"');
    expect(sources['Assert-RehearsalPosture-TwoPC.ps1']).toContain("TIKTOK_MODE is $($envSummary.tiktokMode); expected manual");
    expect(sources['Assert-RehearsalPosture-TwoPC.ps1']).toContain("CURSE_ALLOW_LIVE_TIKTOK_INPUT is $($envSummary.curseAllowLiveTikTokInput); expected 0");
    expect(sources['Assert-RehearsalPosture-TwoPC.ps1']).toContain("SERIAL_DRY_RUN is $($envSummary.serialDryRun); expected 1");
    expect(sources['Assert-RehearsalPosture-TwoPC.ps1']).toContain('live TikTok is armed');
    expect(sources['Assert-RehearsalPosture-TwoPC.ps1']).toContain('serial connector is live');
    expect(sources['Test-GalaxyRehearsal-TwoPC.ps1']).toContain('CURSE_ALLOW_LIVE_TIKTOK_INPUT appears enabled; refusing rehearsal');
    expect(sources['Test-GalaxyRehearsal-TwoPC.ps1']).toContain('live TikTok is armed; refusing rehearsal');
    expect(sources['Test-GalaxyRehearsal-TwoPC.ps1']).toContain('serial connector is live; refusing rehearsal');
    expect(sources['Test-AgentPlaybackCompletion-TwoPC.ps1']).not.toContain('/api/operator/live-tiktok/arm');
    expect(sources['Compare-AgentEventSecret-TwoPC.ps1']).not.toContain('/api/operator/live-tiktok/arm');
    expect(sources['Compare-AgentEventSecret-TwoPC.ps1']).not.toContain('AGENT_EVENT_SECRET=');
  });

  it('require Galaxy audio completion telemetry before passing the full rehearsal helper', () => {
    const source = sources['Test-GalaxyAudioCompletion-TwoPC.ps1'];
    expect(source).toContain("'playback.completed'");
    expect(source).toContain("'playback.started'");
    expect(source).toContain("'playback.queued'");
    expect(source).toContain('required events missing');
    expect(source).toContain('active curses remain after panic reset');
    expect(source).toContain('[switch]$SkipPanicReset');
    expect(source).toContain('postureBlockers');
    expect(source).toContain('rehearsalAttempted');
    expect(source).toContain('correlationChecked');
    expect(source).toContain('$eventValues | Where-Object { $null -ne $_ }');
  });
});
