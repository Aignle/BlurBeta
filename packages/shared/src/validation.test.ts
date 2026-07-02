import { describe, it, expect } from 'vitest';
import {
  isSafeAudioFilename,
  parseTimestampRange,
  isValidUrl,
  isValidUsername,
  clipDurationOk,
  normalizeUsername,
} from './validation.js';

describe('isSafeAudioFilename', () => {
  it('accepts good filenames', () => {
    expect(isSafeAudioFilename('kevin_wii_sports.mp3')).toBe(true);
    expect(isSafeAudioFilename('SongFile-01.WAV')).toBe(true);
  });
  it('rejects path traversal', () => {
    expect(isSafeAudioFilename('../../etc/passwd.mp3')).toBe(false);
    expect(isSafeAudioFilename('foo/bar.mp3')).toBe(false);
    expect(isSafeAudioFilename('foo\\bar.mp3')).toBe(false);
  });
  it('rejects bad extensions', () => {
    expect(isSafeAudioFilename('hack.exe')).toBe(false);
    expect(isSafeAudioFilename('mp3')).toBe(false);
    expect(isSafeAudioFilename('lossless.flac')).toBe(false);
  });
  it('rejects empty / hidden', () => {
    expect(isSafeAudioFilename('')).toBe(false);
    expect(isSafeAudioFilename('.hidden.mp3')).toBe(false);
  });
});

describe('parseTimestampRange', () => {
  it('parses mm:ss-mm:ss', () => {
    expect(parseTimestampRange('0:43-0:53')).toEqual({ startSeconds: 43, endSeconds: 53 });
    expect(parseTimestampRange('1:30-2:00')).toEqual({ startSeconds: 90, endSeconds: 120 });
  });
  it('parses bare seconds', () => {
    expect(parseTimestampRange('5-12')).toEqual({ startSeconds: 5, endSeconds: 12 });
  });
  it('rejects bad input', () => {
    expect(parseTimestampRange('0:43')).toBeNull();
    expect(parseTimestampRange('1:99-2:00')).toBeNull();
    expect(parseTimestampRange('5-3')).toBeNull();
  });
});

describe('clipDurationOk', () => {
  it('respects bounds', () => {
    expect(clipDurationOk(0, 10, 5, 12)).toBe(true);
    expect(clipDurationOk(0, 4, 5, 12)).toBe(false);
    expect(clipDurationOk(0, 13, 5, 12)).toBe(false);
  });
});

describe('isValidUrl', () => {
  it('accepts http(s)', () => {
    expect(isValidUrl('https://youtu.be/abc')).toBe(true);
    expect(isValidUrl('http://localhost')).toBe(true);
  });
  it('rejects others', () => {
    expect(isValidUrl('ftp://x')).toBe(false);
    expect(isValidUrl('javascript:alert(1)')).toBe(false);
    expect(isValidUrl('not a url')).toBe(false);
  });
});

describe('username helpers', () => {
  it('normalizes', () => {
    expect(normalizeUsername('@Kevin')).toBe('kevin');
    expect(normalizeUsername('  ALICE_99 ')).toBe('alice_99');
  });
  it('validates', () => {
    expect(isValidUsername('alice_99')).toBe(true);
    expect(isValidUsername('a')).toBe(false);
    expect(isValidUsername('!!')).toBe(false);
  });
});
