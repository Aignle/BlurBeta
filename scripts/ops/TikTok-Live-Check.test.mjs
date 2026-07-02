import { describe, expect, it } from 'vitest';
import {
  formatEventTimestamp,
  normalizeTimestampMs,
  resolveBaseUrl,
} from './TikTok-Live-Check.lib.mjs';

describe('TikTok live check helpers', () => {
  it('formats second-based database timestamps as real ISO timestamps', () => {
    expect(formatEventTimestamp(1777557600)).toBe('2026-04-30T14:00:00.000Z');
  });

  it('preserves millisecond timestamps', () => {
    expect(normalizeTimestampMs(1777557600000)).toBe(1777557600000);
  });

  it('prefers explicit --base-url over env and trims trailing slashes', () => {
    expect(
      resolveBaseUrl({
        argv: ['--base-url', 'http://10.0.0.114:4310/'],
        env: { ENGINE_BASE_URL: 'http://127.0.0.1:4310' },
      })
    ).toBe('http://10.0.0.114:4310');
  });

  it('uses ENGINE_BASE_URL when no argument is provided', () => {
    expect(
      resolveBaseUrl({
        argv: [],
        env: { ENGINE_BASE_URL: 'http://10.0.0.114:4310' },
      })
    ).toBe('http://10.0.0.114:4310');
  });

  it('falls back to localhost only when no override exists', () => {
    expect(resolveBaseUrl({ argv: [], env: {} })).toBe('http://127.0.0.1:4310');
  });
});
