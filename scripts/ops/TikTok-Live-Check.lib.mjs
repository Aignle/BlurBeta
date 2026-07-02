export function resolveBaseUrl({ argv = [], env = process.env } = {}) {
  const argUrl = readArgValue(argv, '--base-url');
  const baseUrl = argUrl ?? env.ENGINE_BASE_URL ?? 'http://127.0.0.1:4310';
  return String(baseUrl).replace(/\/+$/, '');
}

export function formatEventTimestamp(rawTimestamp) {
  const normalized = normalizeTimestampMs(rawTimestamp);
  if (normalized == null) {
    return 'unknown';
  }
  return new Date(normalized).toISOString();
}

export function normalizeTimestampMs(rawTimestamp) {
  if (rawTimestamp == null) {
    return null;
  }
  const numeric =
    typeof rawTimestamp === 'number'
      ? rawTimestamp
      : Number(rawTimestamp);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return null;
  }
  return numeric < 1e12 ? numeric * 1000 : numeric;
}

function readArgValue(argv, flag) {
  const index = argv.indexOf(flag);
  if (index >= 0 && index + 1 < argv.length) {
    return argv[index + 1];
  }
  const prefix = `${flag}=`;
  const inline = argv.find((value) => value.startsWith(prefix));
  return inline ? inline.slice(prefix.length) : null;
}
