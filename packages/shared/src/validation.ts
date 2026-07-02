/**
 * Pure validation helpers. No I/O. Used by chat command parser, dashboard API,
 * and the agent's filename guard.
 */

export const USERNAME_RE = /^[a-zA-Z0-9_]{3,25}$/;

const ALLOWED_AUDIO_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.m4a'];

export function isValidUsername(s: string): boolean {
  return USERNAME_RE.test(s);
}

/** Strip a leading @ and lowercase. */
export function normalizeUsername(s: string): string {
  return s.trim().replace(/^@/, '').toLowerCase();
}

/** Returns true if the URL parses and is http(s). */
export function isValidUrl(s: string): boolean {
  try {
    const u = new URL(s.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Parses "0:43-0:53" or "43-53" into start/end in seconds.
 * Returns null if invalid.
 */
export function parseTimestampRange(
  s: string
): { startSeconds: number; endSeconds: number } | null {
  const cleaned = s.trim().replace(/\s+/g, '');
  const parts = cleaned.split('-');
  if (parts.length !== 2) return null;
  const start = parseTimestamp(parts[0]!);
  const end = parseTimestamp(parts[1]!);
  if (start === null || end === null) return null;
  if (end <= start) return null;
  return { startSeconds: start, endSeconds: end };
}

function parseTimestamp(s: string): number | null {
  if (!s) return null;
  const parts = s.split(':');
  if (parts.length === 1) {
    const n = Number(parts[0]);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  }
  if (parts.length === 2) {
    const m = Number(parts[0]);
    const sec = Number(parts[1]);
    if (!Number.isFinite(m) || !Number.isFinite(sec)) return null;
    if (m < 0 || sec < 0 || sec >= 60) return null;
    return Math.floor(m * 60 + sec);
  }
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const sec = Number(parts[2]);
    if (![h, m, sec].every(Number.isFinite)) return null;
    if (m >= 60 || sec >= 60) return null;
    return Math.floor(h * 3600 + m * 60 + sec);
  }
  return null;
}

export function clipDurationOk(
  startSeconds: number,
  endSeconds: number,
  minSeconds: number,
  maxSeconds: number
): boolean {
  const dur = endSeconds - startSeconds;
  return dur >= minSeconds && dur <= maxSeconds;
}

/**
 * Validates a filename string is "safe":
 *  - no path separators
 *  - no '..'
 *  - has an allowed audio extension
 *  - non-empty, length sane
 *
 * Does NOT check that the file exists or is inside a folder — the agent does
 * that with realpath in audio.ts. This is a cheap pre-check we run on both
 * sides before any disk access.
 */
export function isSafeAudioFilename(name: string): boolean {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 200) return false;
  if (trimmed.includes('/') || trimmed.includes('\\')) return false;
  if (trimmed.includes('..')) return false;
  if (trimmed.startsWith('.')) return false;
  const lower = trimmed.toLowerCase();
  return ALLOWED_AUDIO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** Soft sanitize a username for log/display output. */
export function safeDisplay(s: string, max = 64): string {
  return s.replace(/[^\w\- .]/g, '').slice(0, max);
}
