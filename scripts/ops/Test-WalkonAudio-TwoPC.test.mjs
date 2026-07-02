import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./Test-WalkonAudio-TwoPC.ps1', import.meta.url), 'utf8');

describe('Test-WalkonAudio-TwoPC PowerShell helper', () => {
  it('defaults to the current two-PC validation URLs and song id', () => {
    expect(source).toContain('[string]$EngineBaseUrl = "http://10.0.0.114:4310"');
    expect(source).toContain('[string]$AgentBaseUrl = "http://10.0.0.56:4311"');
    expect(source).toContain('[int]$SongId = 1');
    expect(source).toContain('[int]$DelaySeconds = 3');
  });

  it('reads AGENT_SHARED_SECRET from the deployed agent env file when not provided', () => {
    expect(source).toContain("release\\agent-oneclick\\.env");
    expect(source).toContain("'AGENT_SHARED_SECRET'");
    expect(source).toContain('[string]$AgentSecret = ""');
    expect(source).toContain('[string]$AgentEnvPath = ""');
  });

  it('routes through the engine walk-on test endpoint and queries agent status with the shared secret', () => {
    expect(source).toContain('/api/walkon/songs/$SongId/test');
    expect(source).toContain('/status');
    expect(source).toContain("'x-agent-secret' = $AgentSecret");
  });
});
