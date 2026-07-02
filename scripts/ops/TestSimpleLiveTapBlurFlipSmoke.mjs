#!/usr/bin/env node

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:45900';
const DEFAULT_TIMEOUT_MS = 1500;
const DEFAULT_TOKEN_ENV = 'BLUR_BRIDGE_CONTROL_TOKEN';

export function parseArgs({ argv = [], env = process.env } = {}) {
  const options = {
    bridgeUrl: cleanBaseUrl(env.SIMPLE_LIVETAP_SMOKE_BRIDGE_URL || env.BLUR_BRIDGE_URL || DEFAULT_BRIDGE_URL),
    timeoutMs: intValue(env.SIMPLE_LIVETAP_SMOKE_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, 100, 30000),
    tokenEnv: stringValue(env.SIMPLE_LIVETAP_BRIDGE_TOKEN_ENV || DEFAULT_TOKEN_ENV),
    armed: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--bridge-url') {
      options.bridgeUrl = cleanBaseUrl(argv[index + 1] || options.bridgeUrl);
      index += 1;
    } else if (arg.startsWith('--bridge-url=')) {
      options.bridgeUrl = cleanBaseUrl(arg.slice('--bridge-url='.length));
    } else if (arg === '--timeout-ms') {
      options.timeoutMs = intValue(argv[index + 1], options.timeoutMs, 100, 30000);
      index += 1;
    } else if (arg.startsWith('--timeout-ms=')) {
      options.timeoutMs = intValue(arg.slice('--timeout-ms='.length), options.timeoutMs, 100, 30000);
    } else if (arg === '--token-env') {
      options.tokenEnv = stringValue(argv[index + 1] || options.tokenEnv);
      index += 1;
    } else if (arg.startsWith('--token-env=')) {
      options.tokenEnv = stringValue(arg.slice('--token-env='.length));
    } else if (arg === '--armed' || arg === '--trigger') {
      options.armed = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    }
  }
  return options;
}

export async function runSimpleLiveTapSmoke(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const bridgeUrl = cleanBaseUrl(options.bridgeUrl || env.SIMPLE_LIVETAP_SMOKE_BRIDGE_URL || env.BLUR_BRIDGE_URL || DEFAULT_BRIDGE_URL);
  const timeoutMs = intValue(options.timeoutMs, DEFAULT_TIMEOUT_MS, 100, 30000);
  const tokenEnv = stringValue(options.tokenEnv || env.SIMPLE_LIVETAP_BRIDGE_TOKEN_ENV || DEFAULT_TOKEN_ENV);
  const token = stringValue(env[tokenEnv]);
  const headers = {
    accept: 'application/json',
    ...(token ? { 'x-bridge-control-token': token } : {}),
  };
  const result = {
    ok: false,
    armed: Boolean(options.armed),
    bridgeUrl,
    tokenEnv,
    tokenConfigured: Boolean(token),
    status: null,
    disable: null,
    enable: null,
    like: null,
    follow: null,
    finalStatus: null,
    cleanup: null,
    safety: {
      liveTikTokUsed: false,
      tikfinityUsed: false,
      envEdited: false,
      nativeOverlayCommands: Boolean(options.armed),
    },
  };

  if (typeof fetchImpl !== 'function') {
    result.status = { ok: false, reason: 'fetch_unavailable' };
    return result;
  }

  result.status = await getJson(fetchImpl, bridgeUrl, '/status', { timeoutMs, headers });
  if (!options.armed) {
    const simple = extractSimpleLiveTap(result.status.response);
    result.ok = Boolean(result.status.ok && simple.enabled === false);
    return result;
  }

  try {
    result.disable = await postJson(fetchImpl, bridgeUrl, '/controls/simple-livetap/disable', {}, { timeoutMs, headers });
    result.enable = await postJson(fetchImpl, bridgeUrl, '/controls/simple-livetap/enable', {
      likesPerFlip: 3,
      flipCooldownMs: 0,
      followsPerBlur: 1,
      blurDurationSeconds: 1,
      blurCooldownMs: 0,
      blurStage: 100,
    }, { timeoutMs, headers });
    result.like = await postJson(fetchImpl, bridgeUrl, '/controls/simple-livetap/test-like', {}, { timeoutMs, headers });
    result.follow = await postJson(fetchImpl, bridgeUrl, '/controls/simple-livetap/test-follow', {}, { timeoutMs, headers });

    await delay(1800);
    result.finalStatus = await getJson(fetchImpl, bridgeUrl, '/api/simple-livetap-status', { timeoutMs, headers });
  } finally {
    result.cleanup = await postJson(fetchImpl, bridgeUrl, '/controls/simple-livetap/disable', {}, { timeoutMs, headers })
      .catch((error) => ({ ok: false, error: sanitizeError(error), response: null }));
  }

  const simple = extractSimpleLiveTap(result.finalStatus?.response);
  const cleanupSimple = extractSimpleLiveTap(result.cleanup?.response);
  result.ok = Boolean(
    result.status.ok
    && result.disable?.ok
    && result.enable?.ok
    && result.like?.ok
    && result.follow?.ok
    && simple.enabled === true
    && (simple.counts?.flipsFired ?? 0) >= 1
    && (simple.counts?.blursFired ?? 0) >= 1
    && simple.activeBlur?.active === false
    && result.cleanup?.ok
    && cleanupSimple.enabled === false
  );
  return result;
}

export function formatSimpleLiveTapSmokeReport(result = {}) {
  const initial = extractSimpleLiveTap(result.status?.response);
  const final = extractSimpleLiveTap(result.finalStatus?.response) || initial;
  const lines = [
    'Simple LiveTap Blur + Flip Synthetic Smoke',
    `Bridge: ${result.bridgeUrl || DEFAULT_BRIDGE_URL}`,
    `Mode: ${result.armed ? 'ARMED synthetic native test' : 'status-only'}`,
    '',
    'Safety:',
    '- No live TikTok call is made.',
    '- No TikFinity /event call is made.',
    '- No .env file is read or edited.',
    result.armed ? '- Native FLIP_SCREEN and SET_STAGE commands may be sent by the bridge.' : '- No synthetic event is posted without --armed.',
    '',
    'Bridge status:',
    `- ${result.status?.ok ? 'PASS' : 'FAIL'} /status ${statusLabel(result.status)}`,
    `- Simple Mode enabled: ${formatBoolean(initial.enabled)}`,
    `- Owner: ${initial.commandOwner || 'unknown'}`,
  ];

  if (result.armed) {
    lines.push(
      '',
      'Synthetic trigger:',
      `- ${result.disable?.ok ? 'PASS' : 'FAIL'} disable/reset ${statusLabel(result.disable)}`,
      `- ${result.enable?.ok ? 'PASS' : 'FAIL'} enable ${statusLabel(result.enable)}`,
      `- ${result.like?.ok ? 'PASS' : 'FAIL'} likes -> FLIP_SCREEN ${statusLabel(result.like)}`,
      `- ${result.follow?.ok ? 'PASS' : 'FAIL'} follow -> SET_STAGE/auto-clear ${statusLabel(result.follow)}`,
      `- Final flips: ${safeCount(final.counts?.flipsFired)}`,
      `- Final blurs: ${safeCount(final.counts?.blursFired)}`,
      `- Final active blur: ${formatBoolean(final.activeBlur?.active)}`,
      `- ${result.cleanup?.ok ? 'PASS' : 'FAIL'} cleanup disables Simple Mode ${statusLabel(result.cleanup)}`,
    );
  } else {
    lines.push('', 'Synthetic trigger:', '- SKIPPED status-only. Pass --armed when the native overlay is visible.');
  }

  lines.push('', result.ok ? 'PASS Simple LiveTap smoke passed.' : 'WARN Simple LiveTap smoke did not prove the requested state.');
  return redactText(lines.join('\n'));
}

function extractSimpleLiveTap(statusPayload = {}) {
  if (statusPayload?.simpleLiveTap && typeof statusPayload.simpleLiveTap === 'object') return statusPayload.simpleLiveTap;
  if (statusPayload?.runtime?.simpleLiveTap && typeof statusPayload.runtime.simpleLiveTap === 'object') return statusPayload.runtime.simpleLiveTap;
  return {};
}

async function getJson(fetchImpl, bridgeUrl, route, options = {}) {
  return fetchJson(fetchImpl, new URL(route, bridgeUrl).toString(), {
    timeoutMs: options.timeoutMs,
    init: {
      method: 'GET',
      headers: options.headers,
    },
  });
}

async function postJson(fetchImpl, bridgeUrl, route, payload, options = {}) {
  return fetchJson(fetchImpl, new URL(route, bridgeUrl).toString(), {
    timeoutMs: options.timeoutMs,
    init: {
      method: 'POST',
      headers: {
        ...options.headers,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
    },
  });
}

async function fetchJson(fetchImpl, url, { timeoutMs, init }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
    const parsed = await parseJsonResponse(response);
    return {
      ok: Boolean(response.ok),
      status: response.status,
      statusText: response.statusText || '',
      response: sanitizeForReport(parsed),
    };
  } catch (error) {
    return {
      ok: false,
      error: sanitizeError(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function parseJsonResponse(response) {
  try {
    return await response.json();
  } catch {
    return await response.text();
  }
}

function sanitizeForReport(value, key = '') {
  if (value === null || value === undefined) return value ?? null;
  if (/token|secret|oauth|authorization|cookie|raw|payload|body|username|displayname|display_name|userid|user_id|comment/i.test(key)) {
    if (typeof value === 'boolean') return value;
    return '[redacted]';
  }
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeForReport(item, key));
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([childKey, childValue]) => [
      childKey,
      sanitizeForReport(childValue, childKey),
    ]));
  }
  return value;
}

function statusLabel(result = {}) {
  if (result.status) return `${result.status}${result.statusText ? ` ${result.statusText}` : ''}`;
  if (result.error) return result.error;
  return '';
}

function formatBoolean(value) {
  if (value === true) return 'yes';
  if (value === false) return 'no';
  return 'unknown';
}

function cleanBaseUrl(value) {
  const text = stringValue(value || DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
  return text || DEFAULT_BRIDGE_URL;
}

function intValue(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

function stringValue(value) {
  return String(value ?? '').trim();
}

function safeCount(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : 0;
}

function redactText(value) {
  return String(value ?? '')
    .replace(/(x-bridge-control-token["']?\s*[:=]\s*["']?)[^"',\s}]+/gi, '$1[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\boauth:[A-Za-z0-9._~+/=-]+/gi, 'oauth:[redacted]')
    .replace(/([?&](?:token|secret|auth|oauth|password|cookie|key)=)[^&\s"']+/gi, '$1[redacted]');
}

function sanitizeError(error) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return redactText(message).slice(0, 500);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function printHelp() {
  console.log([
    'Simple LiveTap Blur + Flip Synthetic Smoke',
    '',
    'Status-only by default. Pass --armed to enable Simple Mode on the local',
    'bridge, send synthetic like/follow events through private bridge routes,',
    'and prove FLIP_SCREEN plus SET_STAGE/auto-clear.',
    '',
    'Usage:',
    '  node scripts/ops/TestSimpleLiveTapBlurFlipSmoke.mjs',
    '  node scripts/ops/TestSimpleLiveTapBlurFlipSmoke.mjs --armed',
    '',
    'Options:',
    '  --bridge-url <url>       Bridge URL (default: http://127.0.0.1:45900)',
    '  --timeout-ms <ms>        Request timeout (default: 1500)',
    '  --token-env <name>       Env var containing bridge control token',
    '  --armed                  Actually send synthetic native-overlay actions',
    '  --help                  Show this help',
  ].join('\n'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseArgs({ argv: process.argv.slice(2), env: process.env });
  if (options.help) {
    printHelp();
  } else {
    runSimpleLiveTapSmoke(options)
      .then((result) => {
        console.log(formatSimpleLiveTapSmokeReport(result));
        process.exitCode = result.ok ? 0 : (result.armed ? 1 : 0);
      })
      .catch((error) => {
        console.error(`Simple LiveTap smoke failed: ${sanitizeError(error)}`);
        process.exitCode = 1;
      });
  }
}
