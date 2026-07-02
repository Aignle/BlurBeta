import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./Preflight-Engine.ps1', import.meta.url), 'utf8');

describe('Preflight-Engine PowerShell wrapper', () => {
  it('resolves the engine base URL from ENGINE_BASE_URL before falling back to localhost', () => {
    expect(source).toContain('[string]$EngineBaseUrl = $env:ENGINE_BASE_URL');
    expect(source).toContain('[string]::IsNullOrWhiteSpace($EngineBaseUrl)');
    expect(source).toContain('$EngineBaseUrl = "http://127.0.0.1:4310"');
  });

  it('normalizes trailing slashes before building API URLs', () => {
    expect(source).toContain("$EngineBaseUrl = $EngineBaseUrl.TrimEnd('/')");
  });
});
