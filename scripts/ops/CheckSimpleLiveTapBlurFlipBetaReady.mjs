#!/usr/bin/env node

import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:45900';
const DEFAULT_OVERLAY_HOST = '127.0.0.1';
const DEFAULT_OVERLAY_PORT = 45888;
const DEFAULT_TIMEOUT_MS = 1500;
const DEFAULT_TOKEN_ENV = 'BLUR_BRIDGE_CONTROL_TOKEN';

export function parseArgs({ argv = [], env = process.env } = {}) {
  const options = {
    bridgeUrl: cleanBaseUrl(env.SIMPLE_LIVETAP_BETA_BRIDGE_URL || env.BLUR_BRIDGE_URL || DEFAULT_BRIDGE_URL),
    overlayHost: stringValue(env.BLUR_OVERLAY_HOST || DEFAULT_OVERLAY_HOST) || DEFAULT_OVERLAY_HOST,
    overlayPort: intValue(env.BLUR_OVERLAY_PORT, DEFAULT_OVERLAY_PORT, 1, 65535),
    timeoutMs: intValue(env.SIMPLE_LIVETAP_BETA_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, 100, 30000),
    tokenEnv: stringValue(env.SIMPLE_LIVETAP_BRIDGE_TOKEN_ENV || DEFAULT_TOKEN_ENV) || DEFAULT_TOKEN_ENV,
    armedSynthetic: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--bridge-url') {
      options.bridgeUrl = cleanBaseUrl(argv[index + 1] || options.bridgeUrl);
      index += 1;
    } else if (arg.startsWith('--bridge-url=')) {
      options.bridgeUrl = cleanBaseUrl(arg.slice('--bridge-url='.length));
    } else if (arg === '--overlay-host') {
      options.overlayHost = stringValue(argv[index + 1] || options.overlayHost) || DEFAULT_OVERLAY_HOST;
      index += 1;
    } else if (arg.startsWith('--overlay-host=')) {
      options.overlayHost = stringValue(arg.slice('--overlay-host='.length)) || DEFAULT_OVERLAY_HOST;
    } else if (arg === '--overlay-port') {
      options.overlayPort = intValue(argv[index + 1], options.overlayPort, 1, 65535);
      index += 1;
    } else if (arg.startsWith('--overlay-port=')) {
      options.overlayPort = intValue(arg.slice('--overlay-port='.length), options.overlayPort, 1, 65535);
    } else if (arg === '--timeout-ms') {
      options.timeoutMs = intValue(argv[index + 1], options.timeoutMs, 100, 30000);
      index += 1;
    } else if (arg.startsWith('--timeout-ms=')) {
      options.timeoutMs = intValue(arg.slice('--timeout-ms='.length), options.timeoutMs, 100, 30000);
    } else if (arg === '--token-env') {
      options.tokenEnv = stringValue(argv[index + 1] || options.tokenEnv) || DEFAULT_TOKEN_ENV;
      index += 1;
    } else if (arg.startsWith('--token-env=')) {
      options.tokenEnv = stringValue(arg.slice('--token-env='.length)) || DEFAULT_TOKEN_ENV;
    } else if (arg === '--armed-synthetic') {
      options.armedSynthetic = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    }
  }

  return options;
}

export async function runSimpleLiveTapBetaReadyCheck(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const tcpProbe = options.tcpProbe || probeTcp;
  const bridgeUrl = cleanBaseUrl(options.bridgeUrl || env.SIMPLE_LIVETAP_BETA_BRIDGE_URL || env.BLUR_BRIDGE_URL || DEFAULT_BRIDGE_URL);
  const overlayHost = stringValue(options.overlayHost || env.BLUR_OVERLAY_HOST || DEFAULT_OVERLAY_HOST) || DEFAULT_OVERLAY_HOST;
  const overlayPort = intValue(options.overlayPort || env.BLUR_OVERLAY_PORT, DEFAULT_OVERLAY_PORT, 1, 65535);
  const timeoutMs = intValue(options.timeoutMs, DEFAULT_TIMEOUT_MS, 100, 30000);
  const tokenEnv = stringValue(options.tokenEnv || env.SIMPLE_LIVETAP_BRIDGE_TOKEN_ENV || DEFAULT_TOKEN_ENV) || DEFAULT_TOKEN_ENV;
  const token = stringValue(env[tokenEnv]);
  const headers = {
    accept: 'application/json',
    ...(token ? { 'x-bridge-control-token': token } : {}),
  };

  const result = {
    ok: false,
    bridgeUrl,
    overlay: { host: overlayHost, port: overlayPort, reachable: false },
    tokenEnv,
    tokenConfigured: Boolean(token),
    armedSynthetic: Boolean(options.armedSynthetic),
    checks: [],
    snapshots: {},
    synthetic: null,
    safety: {
      defaultRunMutatesLiveState: false,
      armedSyntheticUsesLocalControls: Boolean(options.armedSynthetic),
      envEdited: false,
      liveTikTokArmedByCheck: false,
      rawPayloadsPrinted: false,
    },
  };

  if (typeof fetchImpl !== 'function') {
    addCheck(result, 'bridge_fetch_available', false, 'fetch unavailable in this Node runtime');
    return finish(result);
  }

  result.overlay = await tcpProbe({ host: overlayHost, port: overlayPort, timeoutMs });
  addCheck(result, 'native_overlay_tcp_45888_reachable', result.overlay.reachable, result.overlay.error || 'native overlay TCP reachable');

  result.snapshots.status = await getJson(fetchImpl, bridgeUrl, '/status', { timeoutMs, headers });
  addCheck(result, 'bridge_45900_reachable', result.snapshots.status.ok, statusLabel(result.snapshots.status));

  result.snapshots.simple = await getJson(fetchImpl, bridgeUrl, '/api/simple-livetap-status', { timeoutMs, headers });
  addCheck(result, 'simple_status_endpoint_available', result.snapshots.simple.ok, statusLabel(result.snapshots.simple));

  result.snapshots.perf = await getJson(fetchImpl, bridgeUrl, '/perf-watch/state', { timeoutMs, headers });
  addCheck(result, 'perf_watch_warnings_visible', result.snapshots.perf.ok, statusLabel(result.snapshots.perf));

  const simple = extractSimpleLiveTap(result.snapshots.simple.response)
    || extractSimpleLiveTap(result.snapshots.status.response);
  const source = extractSourcePosture(result.snapshots.simple.response, result.snapshots.status.response, result.snapshots.perf.response);
  const perfWarnings = Array.isArray(result.snapshots.perf.response?.warnings)
    ? result.snapshots.perf.response.warnings
    : [];
  const sourceWarnings = Array.isArray(result.snapshots.perf.response?.sourceMode?.warnings)
    ? result.snapshots.perf.response.sourceMode.warnings
    : [];

  addCheck(result, 'simple_status_sanitized', isSimpleStatusSanitized(simple), 'no raw payload, token, username, comment, or secret fields in Simple status');
  addCheck(result, 'simple_enabled_state_explicit', typeof simple?.enabled === 'boolean', `enabled=${formatValue(simple?.enabled)}`);
  addCheck(result, 'livetap_source_posture_visible', source.liveTapVisible, source.summary);
  addCheck(result, 'tikfinity_fallback_off', source.tikfinityFallbackOff, source.tikfinitySummary);
  addCheck(result, 'command_owner_matches_enabled_state', commandOwnerMatches(simple), `enabled=${formatValue(simple?.enabled)} owner=${formatValue(simple?.commandOwner)}`);
  addCheck(result, 'warnings_surfaced', result.snapshots.perf.ok, `${perfWarnings.length} perf warnings, ${sourceWarnings.length} source warnings`);

  if (options.armedSynthetic) {
    result.synthetic = await runArmedSyntheticProof({ fetchImpl, bridgeUrl, timeoutMs, headers });
    addCheck(result, 'armed_synthetic_cleanup_disabled_simple_mode', result.synthetic.cleanupDisabled, result.synthetic.cleanupStatus || '');
    addCheck(result, 'armed_synthetic_flip_proved', result.synthetic.flipProved, result.synthetic.flipStatus || '');
    addCheck(result, 'armed_synthetic_blur_proved', result.synthetic.blurProved, result.synthetic.blurStatus || '');
    addCheck(result, 'armed_synthetic_auto_clear_proved', result.synthetic.autoClearProved, result.synthetic.clearStatus || '');
  }

  return finish(result);
}

export function formatSimpleLiveTapBetaReadyReport(result = {}) {
  const simple = extractSimpleLiveTap(result.snapshots?.simple?.response)
    || extractSimpleLiveTap(result.snapshots?.status?.response)
    || {};
  const perfWarnings = Array.isArray(result.snapshots?.perf?.response?.warnings)
    ? result.snapshots.perf.response.warnings
    : [];
  const sourceWarnings = Array.isArray(result.snapshots?.perf?.response?.sourceMode?.warnings)
    ? result.snapshots.perf.response.sourceMode.warnings
    : [];

  const lines = [
    'Simple LiveTap Blur + Flip Beta Readiness',
    `Bridge: ${result.bridgeUrl || DEFAULT_BRIDGE_URL}`,
    `Native overlay TCP: ${result.overlay?.host || DEFAULT_OVERLAY_HOST}:${result.overlay?.port || DEFAULT_OVERLAY_PORT}`,
    `Mode: ${result.armedSynthetic ? 'armed synthetic rehearsal' : 'read-only check'}`,
    '',
    'Safety:',
    '- Default run is read-only GET + TCP probes only.',
    '- No .env file is read or edited.',
    '- No live TikTok source is armed by this check.',
    result.armedSynthetic
      ? '- --armed-synthetic uses local private controls, sends native overlay actions, then disables Simple Mode.'
      : '- Pass --armed-synthetic only when the native overlay is visible.',
    '',
    'Simple status:',
    `- Enabled: ${formatBoolean(simple.enabled)}`,
    `- Owner: ${simple.commandOwner || 'unknown'}`,
    `- Likes per flip: ${simple.cadences?.likesPerFlip ?? 'unknown'}`,
    `- Follows per blur: ${simple.cadences?.followsPerBlur ?? 'unknown'}`,
    `- Blur stage/duration: ${simple.cadences?.blurStage ?? 'unknown'} for ${simple.cadences?.blurDurationMs ?? 'unknown'}ms`,
    '',
    'Checks:',
  ];

  for (const check of result.checks || []) {
    lines.push(`- ${check.ok ? 'PASS' : 'FAIL'} ${check.name}: ${check.detail || ''}`.trimEnd());
  }

  lines.push('', 'Warnings surfaced:');
  if (!perfWarnings.length && !sourceWarnings.length) {
    lines.push('- none reported by perf-watch/source mode');
  } else {
    for (const warning of [...sourceWarnings, ...perfWarnings].slice(0, 12)) {
      lines.push(`- ${warningLine(warning)}`);
    }
  }

  if (result.armedSynthetic) {
    lines.push(
      '',
      'Armed synthetic proof:',
      `- Flips: ${safeCount(result.synthetic?.finalSimple?.counts?.flipsFired)}`,
      `- Blurs: ${safeCount(result.synthetic?.finalSimple?.counts?.blursFired)}`,
      `- Active blur after wait: ${formatBoolean(result.synthetic?.finalSimple?.activeBlur?.active)}`,
      `- Cleanup disabled Simple Mode: ${formatBoolean(result.synthetic?.cleanupDisabled)}`,
    );
  }

  lines.push('', result.ok ? 'PASS Simple LiveTap beta readiness passed.' : 'FAIL Simple LiveTap beta readiness has blockers.');
  return redactText(lines.join('\n'));
}

async function runArmedSyntheticProof({ fetchImpl, bridgeUrl, timeoutMs, headers }) {
  const proof = {
    cleanupDisabled: false,
    flipProved: false,
    blurProved: false,
    autoClearProved: false,
    enable: null,
    like: null,
    follow: null,
    finalStatus: null,
    cleanup: null,
    finalSimple: null,
    flipStatus: '',
    blurStatus: '',
    clearStatus: '',
    cleanupStatus: '',
  };

  try {
    await postJson(fetchImpl, bridgeUrl, '/controls/simple-livetap/disable', {}, { timeoutMs, headers });
    proof.enable = await postJson(fetchImpl, bridgeUrl, '/controls/simple-livetap/enable', {
      likesPerFlip: 3,
      flipCooldownMs: 0,
      followsPerBlur: 1,
      blurDurationSeconds: 1,
      blurCooldownMs: 0,
      blurStage: 100,
    }, { timeoutMs, headers });
    proof.like = await postJson(fetchImpl, bridgeUrl, '/controls/simple-livetap/test-like', {}, { timeoutMs, headers });
    proof.follow = await postJson(fetchImpl, bridgeUrl, '/controls/simple-livetap/test-follow', {}, { timeoutMs, headers });
    await delay(1800);
    proof.finalStatus = await getJson(fetchImpl, bridgeUrl, '/api/simple-livetap-status', { timeoutMs, headers });
    proof.finalSimple = extractSimpleLiveTap(proof.finalStatus.response) || {};
    proof.flipProved = proof.like.ok && safeCount(proof.finalSimple?.counts?.flipsFired) === 1;
    proof.blurProved = proof.follow.ok && safeCount(proof.finalSimple?.counts?.blursFired) === 1;
    proof.autoClearProved = proof.finalStatus.ok && proof.finalSimple?.activeBlur?.active === false;
    proof.flipStatus = `flips=${safeCount(proof.finalSimple?.counts?.flipsFired)}`;
    proof.blurStatus = `blurs=${safeCount(proof.finalSimple?.counts?.blursFired)}`;
    proof.clearStatus = `activeBlur=${formatBoolean(proof.finalSimple?.activeBlur?.active)}`;
  } finally {
    proof.cleanup = await postJson(fetchImpl, bridgeUrl, '/controls/simple-livetap/disable', {}, { timeoutMs, headers }).catch((error) => ({
      ok: false,
      error: sanitizeError(error),
      response: null,
    }));
    const cleanupSimple = extractSimpleLiveTap(proof.cleanup.response) || {};
    proof.cleanupDisabled = Boolean(proof.cleanup.ok && cleanupSimple.enabled === false && cleanupSimple.commandOwner === 'full_blur_brain');
    proof.cleanupStatus = proof.cleanup.ok
      ? `enabled=${formatBoolean(cleanupSimple.enabled)} owner=${cleanupSimple.commandOwner || 'unknown'}`
      : (proof.cleanup.error || 'cleanup failed');
  }

  return proof;
}

function extractSimpleLiveTap(payload = {}) {
  if (payload?.simpleLiveTap && typeof payload.simpleLiveTap === 'object') return payload.simpleLiveTap;
  if (payload?.runtime?.simpleLiveTap && typeof payload.runtime.simpleLiveTap === 'object') return payload.runtime.simpleLiveTap;
  if (payload?.meter?.scale?.simpleLiveTap && typeof payload.meter.scale.simpleLiveTap === 'object') return payload.meter.scale.simpleLiveTap;
  return null;
}

function extractSourcePosture(simplePayload = {}, statusPayload = {}, perfPayload = {}) {
  const source = simplePayload?.source || {};
  const perfSource = perfPayload?.sourceMode || {};
  const perfTikTok = perfPayload?.tiktok || {};
  const statusTikTok = statusPayload?.tiktok || statusPayload?.runtime?.tiktok || {};
  const tiktokSourceMode = source.tiktokSourceMode || perfSource.mode || statusTikTok.sourceMode || '';
  const mutationAllowedSource = source.mutationAllowedSource || perfSource.mutationAllowedSource || '';
  const liveTapMode = source.liveTapMode || perfTikTok.liveTapMode || statusTikTok.mode || '';
  const liveTapEnabled = source.liveTapEnabled ?? perfTikTok.liveTapEnabled ?? statusTikTok.enabled;
  const tikfinityFallbackEnabled = source.tikfinityLegacyFallbackEnabled ?? perfTikTok.tikfinityFallbackEnabled ?? perfTikTok.tikfinityLegacyFallbackEnabled;

  return {
    liveTapVisible: Boolean(tiktokSourceMode || mutationAllowedSource || liveTapMode || typeof liveTapEnabled === 'boolean'),
    tikfinityFallbackOff: tikfinityFallbackEnabled === false,
    summary: `mode=${formatValue(tiktokSourceMode)} mutation=${formatValue(mutationAllowedSource)} livetap=${formatValue(liveTapEnabled)} ${formatValue(liveTapMode)}`,
    tikfinitySummary: `tikfinityFallback=${formatValue(tikfinityFallbackEnabled)}`,
  };
}

function isSimpleStatusSanitized(simple = {}) {
  if (!simple || typeof simple !== 'object') return false;
  return !/(raw|payload|body|token|secret|oauth|cookie|username|displayName|display_name|userId|user_id|comment|commentText)/i.test(JSON.stringify(simple));
}

function commandOwnerMatches(simple = {}) {
  if (!simple || typeof simple.enabled !== 'boolean') return false;
  return simple.enabled
    ? simple.commandOwner === 'simple_livetap' && simple.soleOverlayOwner === true
    : simple.commandOwner === 'full_blur_brain' && simple.soleOverlayOwner === false;
}

function addCheck(result, name, ok, detail = '') {
  result.checks.push({ name, ok: Boolean(ok), detail: redactText(detail) });
}

function finish(result) {
  result.ok = result.checks.length > 0 && result.checks.every((check) => check.ok);
  result.snapshots = sanitizeForReport(result.snapshots);
  if (result.synthetic) result.synthetic = sanitizeForReport(result.synthetic);
  return result;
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

function probeTcp({ host, port, timeoutMs }) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finishProbe = (payload) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({
        host,
        port,
        reachable: Boolean(payload.reachable),
        error: payload.error || '',
      });
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finishProbe({ reachable: true }));
    socket.once('timeout', () => finishProbe({ reachable: false, error: 'tcp timeout' }));
    socket.once('error', (error) => finishProbe({ reachable: false, error: sanitizeError(error) }));
  });
}

function sanitizeForReport(value, key = '') {
  if (value === null || value === undefined) return value ?? null;
  if (/token|secret|oauth|authorization|cookie|raw|payload|body|username|displayname|display_name|userid|user_id|comment|commenttext/i.test(key)) {
    if (typeof value === 'boolean') return value;
    if (/configured|enabled|available|reachable/i.test(key) && typeof value !== 'object') return value;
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

function redactText(value) {
  return String(value ?? '')
    .replace(/(x-bridge-control-token["']?\s*[:=]\s*["']?)[^"',\s}]+/gi, '$1[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\boauth:[A-Za-z0-9._~+/=-]+/gi, 'oauth:[redacted]')
    .replace(/([?&](?:token|secret|auth|oauth|password|cookie|key)=)[^&\s"']+/gi, '$1[redacted]');
}

function statusLabel(result = {}) {
  if (result.status) return `${result.status}${result.statusText ? ` ${result.statusText}` : ''}`;
  if (result.error) return result.error;
  return '';
}

function warningLine(warning) {
  if (typeof warning === 'string') return redactText(warning);
  if (warning && typeof warning === 'object') {
    const code = warning.code || 'warning';
    const severity = warning.severity || 'info';
    const message = warning.message || warning.suggestedAction || '';
    return redactText(`${severity} ${code}: ${message}`.trim());
  }
  return redactText(String(warning ?? 'warning'));
}

function formatBoolean(value) {
  if (value === true) return 'yes';
  if (value === false) return 'no';
  return 'unknown';
}

function formatValue(value) {
  if (value === undefined || value === null || value === '') return 'unknown';
  if (typeof value === 'boolean') return formatBoolean(value);
  return redactText(String(value));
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

function sanitizeError(error) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return redactText(message).slice(0, 500);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function printHelp() {
  console.log([
    'Simple LiveTap Blur + Flip Beta Readiness',
    '',
    'Read-only by default. Use --armed-synthetic only when the native overlay',
    'is visible and you want the local synthetic flip/blur/auto-clear proof.',
    '',
    'Usage:',
    '  node scripts/ops/CheckSimpleLiveTapBlurFlipBetaReady.mjs',
    '  node scripts/ops/CheckSimpleLiveTapBlurFlipBetaReady.mjs --armed-synthetic',
    '',
    'Options:',
    '  --bridge-url <url>       Bridge URL (default: http://127.0.0.1:45900)',
    '  --overlay-host <host>    Native overlay TCP host (default: 127.0.0.1)',
    '  --overlay-port <port>    Native overlay TCP port (default: 45888)',
    '  --timeout-ms <ms>        Probe timeout (default: 1500)',
    '  --token-env <name>       Env var containing bridge control token',
    '  --armed-synthetic        Enable Simple Mode, prove local actions, then disable',
    '  --help                  Show this help',
  ].join('\n'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseArgs({ argv: process.argv.slice(2), env: process.env });
  if (options.help) {
    printHelp();
  } else {
    runSimpleLiveTapBetaReadyCheck(options)
      .then((result) => {
        console.log(formatSimpleLiveTapBetaReadyReport(result));
        process.exitCode = result.ok ? 0 : 1;
      })
      .catch((error) => {
        console.error(`Simple LiveTap beta readiness failed: ${sanitizeError(error)}`);
        process.exitCode = 1;
      });
  }
}
