#!/usr/bin/env node

import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {
  BRIDGE_MODES,
  DEFAULT_CONFIG,
  createInitialState,
  mapScoreToStage,
  parseGiftDeltas,
  normalizeMode,
  routeEventForMode,
  sendWithRetry,
  shouldSendStage,
  tickState,
} from './BlurOverlayBridge.lib.mjs';
import {
  applySimpleLiveTapEvent,
  createSimpleLiveTapState,
  expireSimpleLiveTapBlur,
  normalizeSimpleLiveTapConfig,
  simpleLiveTapPublicSnapshot,
} from './SimpleLiveTapBlurFlip.mjs';

const runtime = {
  bridgeHost: envString('BLUR_BRIDGE_HOST', '127.0.0.1'),
  bridgePort: envInt('BLUR_BRIDGE_PORT', 45900, 1, 65535),
  overlayHost: envString('BLUR_OVERLAY_HOST', '127.0.0.1'),
  overlayPort: envInt('BLUR_OVERLAY_PORT', 45888, 1, 65535),
  overlayAuthToken: envString('BLUR_OVERLAY_AUTH_TOKEN', ''),
  overlayTimeoutMs: envInt('BLUR_OVERLAY_TIMEOUT_MS', 1200, 100, 30000),
  tiktokSourceMode: envString('TIKTOK_SOURCE_MODE', 'custom_primary'),
  customTikTok: {
    enabled: envBool('BLUR_TIKTOK_ENABLED', false),
    mode: envString('BLUR_TIKTOK_MODE', 'observe'),
  },
  legacyEventFallbackActive: envBool('BLUR_TIKFINITY_FALLBACK_ENABLED', false),
  simpleLiveTap: normalizeSimpleLiveTapConfig({
    enabled: envBool('BLUR_SIMPLE_LIVETAP_ENABLED', false),
    likesPerFlip: envInt('BLUR_SIMPLE_LIKES_PER_FLIP', 500, 1, 1000000),
    flipCooldownMs: envInt('BLUR_SIMPLE_FLIP_COOLDOWN_MS', 8000, 0, 3600000),
    followsPerBlur: envInt('BLUR_SIMPLE_FOLLOWS_PER_BLUR', 1, 1, 100000),
    blurDurationMs: envInt('BLUR_SIMPLE_BLUR_DURATION_S', 5, 1, 3600) * 1000,
    blurCooldownMs: envInt('BLUR_SIMPLE_BLUR_COOLDOWN_MS', 0, 0, 3600000),
    blurStage: envInt('BLUR_SIMPLE_BLUR_STAGE', 100, 0, 100),
  }),
  dryRun: envBool('BLUR_BRIDGE_DRY_RUN', false),
  initialMode: normalizeMode(envString('TIKFINITY_BRIDGE_MODE', envString('BLUR_BRIDGE_MODE', 'off'))),
  logFilePath: envString('BLUR_BRIDGE_LOG_FILE', defaultLogFilePath()),
};

const config = {
  ...DEFAULT_CONFIG,
  maxScore: envInt('BLUR_MAX_SCORE', DEFAULT_CONFIG.maxScore, 1, 1000),
  maxStage: envInt('BLUR_MAX_STAGE', DEFAULT_CONFIG.maxStage, 1, 100),
  initialScore: envInt('BLUR_START_SCORE', DEFAULT_CONFIG.initialScore, 0, 1000),
  decayIntervalMs: envInt('BLUR_DECAY_INTERVAL_MS', DEFAULT_CONFIG.decayIntervalMs, 100, 3600000),
  decayDelta: envInt('BLUR_DECAY_DELTA', DEFAULT_CONFIG.decayDelta, -1000, 1000),
  galaxyClearMs: envInt('BLUR_GALAXY_CLEAR_MS', DEFAULT_CONFIG.galaxyClearMs, 1000, 600000),
  afterGalaxyScore: envInt('BLUR_AFTER_GALAXY_SCORE', DEFAULT_CONFIG.afterGalaxyScore, 0, 1000),
  likeDelta: envInt('BLUR_LIKE_DELTA', DEFAULT_CONFIG.likeDelta, -1000, 1000),
  followDelta: envInt('BLUR_FOLLOW_DELTA', DEFAULT_CONFIG.followDelta, -1000, 1000),
  likesPerStep: envInt('BLUR_LIKES_PER_STEP', DEFAULT_CONFIG.likesPerStep, 1, 100000),
  followsPerStep: envInt('BLUR_FOLLOWS_PER_STEP', DEFAULT_CONFIG.followsPerStep, 1, 100000),
  galaxyGiftName: envString('BLUR_GALAXY_GIFT_NAME', DEFAULT_CONFIG.galaxyGiftName),
  giftDeltas: parseGiftDeltas(process.env.BLUR_GIFT_DELTAS ?? ''),
};

config.initialScore = Math.min(config.initialScore, config.maxScore);
config.afterGalaxyScore = Math.min(config.afterGalaxyScore, config.maxScore);

let state = createInitialState(Date.now(), config);
let lastOverlayResult = null;
let currentMode = runtime.initialMode;
let simpleLiveTapState = createSimpleLiveTapState();
const recentDashboardEvents = {
  likes: [],
  follows: [],
  galaxies: [],
};

if (currentMode === 'blur') {
  await syncStage('startup', true);
}

const timer = setInterval(() => {
  tickSimpleLiveTap().catch((error) => {
    log('simple_livetap.tick_error', { error: error.message });
  });

  const result = tickState(state, config, Date.now());
  state = result.state;
  if (
    !result.changes.includes('no_decay_due') &&
    !result.changes.includes('galaxy_active_no_decay') &&
    !result.changes.includes('decay_disabled')
  ) {
    syncStage(`timer:${result.changes.join(',')}`, result.forceSync).catch((error) => {
      log('tick.error', { error: error.message });
    });
  }
}, 1000);

const server = http.createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    writeJson(response, 500, { ok: false, error: error.message });
  });
});

server.listen(runtime.bridgePort, runtime.bridgeHost, () => {
  log('bridge.started', {
    url: `http://${runtime.bridgeHost}:${runtime.bridgePort}`,
    overlay: `${runtime.overlayHost}:${runtime.overlayPort}`,
    dryRun: runtime.dryRun,
    mode: currentMode,
    note: 'TikFinity Trigger WebHook should call /event with query params',
  });
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    clearInterval(timer);
    server.close(() => process.exit(0));
  });
}

async function handleRequest(request, response) {
  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? '127.0.0.1'}`);

  if (request.method === 'GET' && url.pathname === '/status') {
    writeJson(response, 200, statusPayload());
    return;
  }

  if (request.method === 'GET' && url.pathname === '/mode') {
    writeJson(response, 200, modePayload());
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/simple-livetap-status') {
    writeJson(response, 200, simpleLiveTapStatusPayload());
    return;
  }

  if (request.method === 'GET' && url.pathname === '/perf-watch/state') {
    writeJson(response, 200, perfWatchStatePayload());
    return;
  }

  if (request.method === 'GET' && (url.pathname === '/meter' || url.pathname === '/meter.html')) {
    writeHtml(response, 200, meterHtml());
    return;
  }

  if (request.method === 'GET' && (url.pathname === '/controls' || url.pathname === '/controls.html')) {
    writeHtml(response, 200, controlsHtml());
    return;
  }

  if (request.method === 'POST' && url.pathname === '/standby') {
    currentMode = 'off';
    state = createInitialState(Date.now(), { ...config, initialScore: 0 });
    const sync = await syncStage('standby', true);
    const result = { ok: sync.ok, ...modePayload(), state: publicState(), meter: meterPayload(), sync };
    log('bridge.standby', result);
    writeJson(response, sync.ok ? 200 : 503, result);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/go-live') {
    currentMode = 'blur';
    state = {
      ...createInitialState(Date.now(), config),
      last_sent_stage: state.last_sent_stage,
    };
    const sync = await syncStage('go-live', true);
    const result = { ok: sync.ok, ...modePayload(), state: publicState(), meter: meterPayload(), sync };
    log('bridge.go_live', result);
    writeJson(response, sync.ok ? 200 : 503, result);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/scale') {
    const body = await readRequestBody(request);
    const input = {
      ...Object.fromEntries(url.searchParams.entries()),
      ...body,
    };
    config.likesPerStep = clampRuntimeInt(input.likesPerStep ?? input.likes_per_step, config.likesPerStep, 1, 100000);
    config.followsPerStep = clampRuntimeInt(input.followsPerStep ?? input.follows_per_step, config.followsPerStep, 1, 100000);
    updateSimpleLiveTapConfigFromInput(input);
    const result = { ok: true, scale: scalePayload(), state: publicState(), meter: meterPayload() };
    log('scale.updated', result);
    writeJson(response, 200, result);
    return;
  }

  const simpleControl = url.pathname.match(/^\/controls\/simple-livetap\/([^/]+)$/);
  if (request.method === 'POST' && simpleControl) {
    const body = await readRequestBody(request);
    const result = await handleSimpleLiveTapControl(decodeURIComponent(simpleControl[1]), {
      ...Object.fromEntries(url.searchParams.entries()),
      ...body,
    });
    writeJson(response, result.statusCode, result.payload);
    return;
  }

  if (request.method === 'POST' && url.pathname.startsWith('/mode/')) {
    const requestedMode = decodeURIComponent(url.pathname.slice('/mode/'.length));
    const mode = normalizeMode(requestedMode);
    if (!BRIDGE_MODES.includes(mode)) {
      writeJson(response, 400, { ok: false, error: `invalid mode: ${requestedMode}`, modes: BRIDGE_MODES });
      return;
    }

    currentMode = mode;
    const sync = currentMode === 'blur'
      ? await syncStage('mode:blur', true)
      : { ok: true, skipped: true, reason: `mode ${currentMode} does not target blur overlay` };
    const result = { ok: sync.ok, ...modePayload(), sync };
    log('mode.changed', result);
    writeJson(response, sync.ok ? 200 : 503, result);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/reset') {
    state = {
      ...createInitialState(Date.now(), { ...config, initialScore: 0 }),
      last_sent_stage: state.last_sent_stage,
    };
    const sync = currentMode === 'blur'
      ? await syncStage('reset', true)
      : { ok: true, skipped: true, reason: `mode ${currentMode} does not target blur overlay` };
    writeJson(response, 200, { ok: sync.ok, state: publicState(), sync });
    return;
  }

  if ((request.method === 'GET' || request.method === 'POST') && url.pathname === '/event') {
    const body = request.method === 'POST' ? await readRequestBody(request) : {};
    const event = {
      ...Object.fromEntries(url.searchParams.entries()),
      ...body,
    };

    if (event.type === 'status') {
      writeJson(response, 200, statusPayload());
      return;
    }

    const nowMs = Date.now();
    if (runtime.simpleLiveTap.enabled && simpleLiveTapEventCanOwnNativeOverlay(event)) {
      const simple = await applySimpleLiveTapBridgeEvent(event, { nowMs, logType: 'simple_livetap.live_event' });
      writeJson(response, simple.ok ? 200 : 503, simple);
      return;
    }

    const applied = routeEventForMode(currentMode, state, event, config, nowMs);
    state = applied.state;
    const sync = applied.shouldSyncOverlay
      ? await syncStage(`event:${applied.event.type}`, applied.forceSync)
      : { ok: true, skipped: true, reason: `mode ${currentMode} does not target blur overlay` };
    const result = {
      ok: sync.ok,
      mode: applied.mode,
      outputKind: applied.outputKind,
      event: applied.event,
      changes: applied.changes,
      message: applied.message,
      mappedStage: applied.stage,
      state: publicState(),
      meter: meterPayload(),
      dashboard: dashboardPayload(),
      sync,
    };
    recordDashboardEvent(event, applied, result);
    result.dashboard = dashboardPayload();
    result.meter.dashboard = result.dashboard;
    log('event.processed', result);
    writeJson(response, 200, result);
    return;
  }

  writeJson(response, 404, {
    ok: false,
    error: 'not found',
    routes: [
      'GET|POST /event',
      'GET /status',
      'GET /meter',
      'GET /meter.html',
      'GET /controls',
      'GET /controls.html',
      'POST /reset',
      'POST /scale',
      'GET /mode',
      'GET /api/simple-livetap-status',
      'GET /perf-watch/state',
      'POST /mode/:mode',
      'POST /controls/simple-livetap/:action',
    ],
  });
}

async function syncStage(reason, force) {
  const stage = mapScoreToStage(state.deg_score, config);
  const decision = shouldSendStage(state, stage, force);
  if (!decision.send) {
    return { ok: true, skipped: true, reason: decision.reason, stage };
  }

  const command = `SET_STAGE ${stage}`;
  const result = runtime.dryRun
    ? { ok: true, command, dryRun: true, attempts: [{ attempt: 1, ok: true, response: 'DRY_RUN' }] }
    : await sendWithRetry((line) => sendOverlayLine(line), command, 2);

  lastOverlayResult = { ...result, reason, stage, at: new Date().toISOString() };
  log('overlay.sync', lastOverlayResult);

  if (result.ok) {
    state.last_sent_stage = stage;
  }

  return { ...result, reason, stage };
}

async function sendOverlayCommand(command, reason, stage = undefined) {
  const result = runtime.dryRun
    ? { ok: true, command, dryRun: true, attempts: [{ attempt: 1, ok: true, response: 'DRY_RUN' }] }
    : await sendWithRetry((line) => sendOverlayLine(line), command, 2);

  lastOverlayResult = {
    ...result,
    reason,
    ...(stage === undefined ? {} : { stage }),
    at: new Date().toISOString(),
  };
  log('overlay.command', lastOverlayResult);
  if (result.ok && stage !== undefined) state.last_sent_stage = stage;
  return lastOverlayResult;
}

function sendSimpleLiveTapStage(stage, reason) {
  return sendOverlayCommand(`SET_STAGE ${stage}`, reason, stage);
}

function sendOverlayLine(command) {
  const line = runtime.overlayAuthToken
    ? `AUTH ${runtime.overlayAuthToken} ${command}\n`
    : `${command}\n`;

  return new Promise((resolve, reject) => {
    const socket = net.createConnection({
      host: runtime.overlayHost,
      port: runtime.overlayPort,
      timeout: runtime.overlayTimeoutMs,
    });
    let buffered = '';
    let settled = false;

    const done = (error, response) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(String(response ?? '').trim());
    };

    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(line));
    socket.on('data', (chunk) => {
      buffered += chunk;
      if (buffered.includes('\n')) {
        done(null, buffered);
      }
    });
    socket.on('timeout', () => done(new Error(`overlay timeout after ${runtime.overlayTimeoutMs}ms`)));
    socket.on('error', done);
    socket.on('close', () => {
      if (!settled) done(null, buffered);
    });
  });
}

async function readRequestBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};

  const contentType = String(request.headers['content-type'] ?? '').toLowerCase();
  if (contentType.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(raw).entries());
  }
  return JSON.parse(raw);
}

function statusPayload() {
  return {
    ok: true,
    mode: currentMode,
    streamActive: currentMode === 'blur',
    modes: BRIDGE_MODES,
    state: publicState(),
    meter: meterPayload(),
    dashboard: dashboardPayload(),
    simpleLiveTap: simpleLiveTapPayload(),
    tiktok: tiktokStatusPayload(),
    mappedStage: mapScoreToStage(state.deg_score, config),
    runtime: {
      bridgeHost: runtime.bridgeHost,
      bridgePort: runtime.bridgePort,
      overlayHost: runtime.overlayHost,
      overlayPort: runtime.overlayPort,
      overlayTimeoutMs: runtime.overlayTimeoutMs,
      dryRun: runtime.dryRun,
      overlayAuthConfigured: Boolean(runtime.overlayAuthToken),
      initialMode: runtime.initialMode,
      logFilePath: runtime.logFilePath,
      simpleLiveTap: simpleLiveTapPayload(),
    },
    config: {
      maxScore: config.maxScore,
      maxStage: config.maxStage,
      initialScore: config.initialScore,
      decayIntervalMs: config.decayIntervalMs,
      decayDelta: config.decayDelta,
      galaxyClearMs: config.galaxyClearMs,
      afterGalaxyScore: config.afterGalaxyScore,
      likeDelta: config.likeDelta,
      followDelta: config.followDelta,
      likesPerStep: config.likesPerStep,
      followsPerStep: config.followsPerStep,
      galaxyGiftName: config.galaxyGiftName,
      giftDeltas: config.giftDeltas,
    },
    lastOverlayResult,
  };
}

function simpleLiveTapPayload(now = Date.now()) {
  return simpleLiveTapPublicSnapshot(simpleLiveTapState, runtime.simpleLiveTap, now);
}

function simpleLiveTapStatusPayload(now = Date.now()) {
  return {
    ok: true,
    simpleLiveTap: simpleLiveTapPayload(now),
    source: {
      tiktokSourceMode: runtime.tiktokSourceMode,
      mutationAllowedSource: mutationAllowedSource(),
      liveTapProductionActive: mutationAllowedSource() === 'custom_tiktok',
      liveTapMode: runtime.customTikTok.mode,
      liveTapEnabled: runtime.customTikTok.enabled,
      tikfinityLegacyFallbackEnabled: runtime.legacyEventFallbackActive,
    },
  };
}

function perfWatchStatePayload() {
  return {
    ok: true,
    readOnly: true,
    sourceMode: {
      mode: runtime.tiktokSourceMode,
      mutationAllowedSource: mutationAllowedSource(),
      warnings: sourceWarnings(),
    },
    tiktok: {
      liveTapEnabled: runtime.customTikTok.enabled,
      liveTapMode: runtime.customTikTok.mode,
      tikfinityFallbackEnabled: runtime.legacyEventFallbackActive,
    },
    warnings: [],
  };
}

function tiktokStatusPayload() {
  return {
    sourceMode: runtime.tiktokSourceMode,
    primarySource: mutationAllowedSource(),
    mutationAllowedSource: mutationAllowedSource(),
    allowedMutatingSource: mutationAllowedSource(),
    liveTapEnabled: runtime.customTikTok.enabled,
    liveTapMode: runtime.customTikTok.mode,
    tikfinityLegacyFallbackEnabled: runtime.legacyEventFallbackActive,
  };
}

function mutationAllowedSource() {
  if (runtime.tiktokSourceMode === 'custom_primary' && runtime.customTikTok.enabled && runtime.customTikTok.mode === 'active') {
    return 'custom_tiktok';
  }
  if (runtime.tiktokSourceMode === 'tikfinity_primary' && runtime.legacyEventFallbackActive) {
    return 'tikfinity_or_legacy_event';
  }
  return '';
}

function sourceWarnings() {
  if (runtime.customTikTok.enabled && runtime.legacyEventFallbackActive) {
    return [{
      code: 'duplicate_tiktok_sources',
      severity: 'warn',
      message: 'LiveTap and TikFinity fallback are both enabled; keep only one mutating source active.',
    }];
  }
  return [];
}

function modePayload() {
  return {
    ok: true,
    mode: currentMode,
    streamActive: currentMode === 'blur',
    modes: BRIDGE_MODES,
  };
}

function publicState() {
  return {
    deg_score: state.deg_score,
    galaxy_active: state.galaxy_active,
    galaxy_clear_until: state.galaxy_clear_until,
    follow_count: state.follow_count,
    like_count: state.like_count,
    follow_progress: state.follow_progress,
    like_progress: state.like_progress,
    last_sent_stage: state.last_sent_stage,
    last_event_type: state.last_event_type,
    last_event_label: state.last_event_label,
    last_event_at: state.last_event_at,
    last_update_at: state.last_update_at,
  };
}

function meterPayload() {
  const now = Date.now();
  const score = state.deg_score;
  const maxScore = config.maxScore;
  const percent = Math.round((score / maxScore) * 100);
  const galaxyRemainingMs = state.galaxy_active ? Math.max(0, state.galaxy_clear_until - now) : 0;
  return {
    title: 'TikFinity Curse Meter',
    score,
    maxScore,
    percent,
    stage: mapScoreToStage(score, config),
    maxStage: config.maxStage,
    galaxyActive: state.galaxy_active,
    galaxyRemainingMs,
    galaxyRemainingSeconds: Math.ceil(galaxyRemainingMs / 1000),
    scale: scalePayload(),
    dashboard: dashboardPayload(),
    lastEventType: state.last_event_type,
    lastEventLabel: state.last_event_label,
    hasRealEvent: state.last_event_type !== 'startup',
    lastEventAt: state.last_event_at,
    updatedAt: new Date(now).toISOString(),
  };
}

function dashboardPayload() {
  return {
    likes: [...recentDashboardEvents.likes],
    follows: [...recentDashboardEvents.follows],
    galaxies: [...recentDashboardEvents.galaxies],
  };
}

function recordDashboardEvent(rawEvent, applied, result) {
  const entry = {
    at: new Date().toISOString(),
    mode: applied.mode,
    type: applied.event.type,
    count: applied.event.count,
    giftName: applied.event.giftName || '',
    displayName: eventViewerName(rawEvent),
    changes: applied.changes,
    score: result.meter?.score,
    percent: result.meter?.percent,
    galaxyActive: Boolean(result.meter?.galaxyActive),
  };

  if (applied.event.type === 'like') {
    pushRecent(recentDashboardEvents.likes, entry);
  } else if (applied.event.type === 'follow') {
    pushRecent(recentDashboardEvents.follows, entry);
  } else if (applied.event.type === 'gift') {
    pushRecent(recentDashboardEvents.galaxies, entry);
  }
}

function pushRecent(items, entry) {
  items.unshift(entry);
  items.splice(12);
}

function eventViewerName(rawEvent) {
  const value = rawEvent.displayName ?? rawEvent.display_name ?? rawEvent.username ?? rawEvent.uniqueId ?? rawEvent.user ?? 'viewer';
  const name = String(value ?? '').trim();
  return name || 'viewer';
}

function scalePayload() {
  return {
    likesPerStep: config.likesPerStep,
    followsPerStep: config.followsPerStep,
    likeCount: state.like_count,
    followCount: state.follow_count,
    likeProgress: state.like_progress,
    followProgress: state.follow_progress,
    likesUntilNextStep: Math.max(0, config.likesPerStep - state.like_progress),
    followsUntilNextStep: Math.max(0, config.followsPerStep - state.follow_progress),
    likeDelta: config.likeDelta,
    followDelta: config.followDelta,
    simpleLiveTap: simpleLiveTapPayload(),
  };
}

async function handleSimpleLiveTapControl(action, body = {}, nowMs = Date.now()) {
  if (action === 'enable') {
    updateSimpleLiveTapConfigFromInput({ ...body, enabled: true });
    simpleLiveTapState = createSimpleLiveTapState(nowMs);
    const clear = await sendSimpleLiveTapStage(0, 'simple_livetap:enable_clear');
    return simpleControlResult(action, clear, nowMs);
  }

  if (action === 'disable') {
    runtime.simpleLiveTap.enabled = false;
    simpleLiveTapState = createSimpleLiveTapState(nowMs);
    const clear = await sendSimpleLiveTapStage(0, 'simple_livetap:disable_clear');
    return simpleControlResult(action, clear, nowMs);
  }

  if (action === 'clear') {
    simpleLiveTapState = createSimpleLiveTapState(nowMs);
    const clear = await sendSimpleLiveTapStage(0, 'simple_livetap:manual_clear');
    return simpleControlResult(action, clear, nowMs);
  }

  if (action === 'test-like' || action === 'test-follow') {
    updateSimpleLiveTapConfigFromInput(body);
    const event = action === 'test-like'
      ? { type: 'like', count: runtime.simpleLiveTap.likesPerFlip }
      : { type: 'follow', count: runtime.simpleLiveTap.followsPerBlur };
    const result = await applySimpleLiveTapBridgeEvent(event, {
      nowMs,
      logType: `simple_livetap.operator_${action}`,
    });
    return { statusCode: result.ok ? 200 : 503, payload: { ...result, action } };
  }

  return {
    statusCode: 400,
    payload: {
      ok: false,
      error: `invalid Simple LiveTap action: ${action}`,
      simpleLiveTap: simpleLiveTapPayload(nowMs),
    },
  };
}

function simpleControlResult(action, overlay, nowMs) {
  const payload = {
    ok: Boolean(overlay.ok),
    action,
    simpleLiveTap: simpleLiveTapPayload(nowMs),
    overlay: publicOverlayResult(overlay),
  };
  log(overlay.ok ? `simple_livetap.${action}` : `simple_livetap.${action}_failed`, payload);
  return { statusCode: overlay.ok ? 200 : 503, payload };
}

function updateSimpleLiveTapConfigFromInput(input = {}) {
  const next = { ...runtime.simpleLiveTap };
  const fields = {
    enabled: input.enabled ?? input.simpleLiveTapEnabled ?? input.simple_livetap_enabled,
    likesPerFlip: input.likesPerFlip ?? input.likes_per_flip,
    flipCooldownMs: input.flipCooldownMs ?? input.flip_cooldown_ms,
    followsPerBlur: input.followsPerBlur ?? input.follows_per_blur,
    blurDurationMs: input.blurDurationMs ?? input.blur_duration_ms ?? secondsInputToMs(input.blurDurationSeconds ?? input.blur_duration_seconds),
    blurCooldownMs: input.blurCooldownMs ?? input.blur_cooldown_ms,
    blurStage: input.blurStage ?? input.blur_stage,
  };
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) next[key] = value;
  }
  runtime.simpleLiveTap = normalizeSimpleLiveTapConfig(next);
}

function secondsInputToMs(value) {
  if (value === undefined || value === null || value === '') return undefined;
  return clampRuntimeInt(value, 5, 1, 3600) * 1000;
}

function simpleLiveTapEventCanOwnNativeOverlay(event = {}) {
  if (!runtime.simpleLiveTap.enabled) return false;
  const source = String(event.source ?? event.platform ?? '').toLowerCase();
  const explicitLiveTap = ['livetap', 'custom_tiktok', 'custom', 'direct', 'tiktok'].some((needle) => source.includes(needle));
  const localSynthetic = event.debug === '1' || event.synthetic === true;
  const type = String(event.type ?? event.eventType ?? event.kind ?? '').toLowerCase();
  return (explicitLiveTap || localSynthetic) && ['like', 'likes', 'follow', 'viewer_like', 'viewer_follow'].includes(type);
}

async function applySimpleLiveTapBridgeEvent(rawEvent = {}, options = {}) {
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const update = applySimpleLiveTapEvent(simpleLiveTapState, rawEvent, runtime.simpleLiveTap, nowMs);
  simpleLiveTapState = update.state;
  const overlayResults = [];

  for (const action of update.actions) {
    if (action.type === 'flip') {
      overlayResults.push(await sendOverlayCommand(action.command, action.reason));
    } else if (action.type === 'set_blur' || action.type === 'clear_blur') {
      overlayResults.push(await sendSimpleLiveTapStage(action.stage, action.reason));
    }
  }

  const result = {
    ok: overlayResults.every((entry) => entry.ok !== false),
    mode: currentMode,
    source: 'custom_tiktok',
    outputKind: 'simple_livetap_native_overlay',
    event: {
      type: update.event.type,
      count: update.event.count,
    },
    changes: simpleLiveTapChanges(update),
    message: 'Simple LiveTap Mode handled this event as sole native overlay owner.',
    mutationApplied: true,
    fullBlurBrainSkipped: true,
    simpleLiveTap: simpleLiveTapPayload(nowMs),
    overlay: overlayResults.map(publicOverlayResult),
    sync: overlayResults.length > 0
      ? publicOverlayResult(overlayResults[overlayResults.length - 1])
      : { ok: true, skipped: true, reason: update.reason || 'no_native_action' },
    state: publicState(),
    meter: meterPayload(),
    dashboard: dashboardPayload(),
  };
  log(options.logType || 'simple_livetap.event', result);
  return result;
}

function simpleLiveTapChanges(update = {}) {
  const changes = [];
  for (const action of update.actions ?? []) {
    if (action.type === 'flip') changes.push('simple_livetap_flip');
    if (action.type === 'set_blur') changes.push('simple_livetap_blur');
    if (action.type === 'clear_blur') changes.push('simple_livetap_blur_expired');
  }
  if (update.blocked?.length) changes.push(`simple_livetap_${update.blocked[0]}`);
  if (changes.length === 0) changes.push(`simple_livetap_${update.action || 'counted'}`);
  return changes;
}

async function tickSimpleLiveTap(nowMs = Date.now()) {
  if (!runtime.simpleLiveTap.enabled) return null;
  const update = expireSimpleLiveTapBlur(simpleLiveTapState, nowMs);
  simpleLiveTapState = update.state;
  if (!update.actions.length) return null;
  const overlayResults = [];
  for (const action of update.actions) {
    overlayResults.push(await sendSimpleLiveTapStage(action.stage, action.reason));
  }
  const result = {
    ok: overlayResults.every((entry) => entry.ok !== false),
    changes: simpleLiveTapChanges(update),
    simpleLiveTap: simpleLiveTapPayload(nowMs),
    overlay: overlayResults.map(publicOverlayResult),
  };
  log(result.ok ? 'simple_livetap.expired' : 'simple_livetap.expire_failed', result);
  return result;
}

function publicOverlayResult(result = {}) {
  return {
    ok: Boolean(result.ok),
    skipped: Boolean(result.skipped),
    dryRun: Boolean(result.dryRun),
    command: result.command || '',
    reason: result.reason || '',
    stage: result.stage ?? null,
    error: result.error || '',
  };
}

function meterHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>TikFinity Curse Meter</title>
  <style>
    :root {
      color-scheme: dark;
      --hot: #ff3f2f;
      --good: #78ffb0;
      --ink: #fffaf0;
      --muted: rgba(255, 250, 240, 0.72);
      --panel: rgba(8, 9, 12, 0.88);
    }
    html, body {
      margin: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: transparent;
      font-family: "Bahnschrift", "Segoe UI", sans-serif;
      color: var(--ink);
    }
    .meter {
      position: absolute;
      left: 50%;
      bottom: clamp(18px, 5vh, 48px);
      width: min(74vw, 280px);
      transform: translateX(-50%);
      padding: 12px 14px 14px;
      border: 1px solid rgba(255,255,255,0.22);
      border-left: 6px solid var(--hot);
      border-radius: 8px;
      background:
        linear-gradient(145deg, rgba(255, 63, 47, 0.22), transparent 46%),
        linear-gradient(160deg, var(--panel), rgba(18, 11, 11, 0.9));
      box-shadow: 0 14px 38px rgba(0,0,0,0.48);
      backdrop-filter: blur(10px);
    }
    .kicker {
      font-size: 11px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }
    .score {
      display: flex;
      align-items: baseline;
      gap: 8px;
      margin-top: 2px;
      font-size: 58px;
      line-height: 0.9;
      font-weight: 900;
      text-shadow: 0 0 26px rgba(255,63,47,0.42);
    }
    .unit {
      font-size: 22px;
      color: var(--muted);
      font-weight: 800;
    }
    .bar {
      margin: 10px 0 0;
      height: 12px;
      border-radius: 999px;
      background: rgba(255,255,255,0.13);
      overflow: hidden;
    }
    .fill {
      width: 0%;
      height: 100%;
      border-radius: inherit;
      background: linear-gradient(90deg, #68ff9d, #f5d24d 54%, #ff4d2e);
      box-shadow: 0 0 22px rgba(255,77,46,0.55);
      transition: width 220ms ease;
    }
    .galaxy {
      min-width: 104px;
      margin-top: 6px;
      padding: 6px 9px;
      border-radius: 999px;
      color: var(--ink);
      background: rgba(255,255,255,0.12);
      border: 1px solid rgba(255,255,255,0.18);
      font-weight: 800;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      text-align: center;
    }
    .galaxy.active {
      color: #06120c;
      background: var(--good);
      border-color: transparent;
    }
  </style>
</head>
<body>
  <section class="meter">
    <div class="top">
      <div>
        <div class="kicker">Curse Blur</div>
        <div class="score"><span id="score">--</span><span class="unit">%</span></div>
      </div>
      <div id="galaxy" class="galaxy">Galaxy</div>
    </div>
    <div class="bar"><div id="fill" class="fill"></div></div>
  </section>
  <script>
    const score = document.getElementById('score');
    const fill = document.getElementById('fill');
    const galaxy = document.getElementById('galaxy');

    async function refresh() {
      try {
        const response = await fetch('/status', { cache: 'no-store' });
        const data = await response.json();
        const meter = data.meter;
        const percent = Math.max(0, Math.min(100, meter.percent));
        score.textContent = percent;
        fill.style.width = percent + '%';
        galaxy.classList.toggle('active', Boolean(meter.galaxyActive));
        galaxy.textContent = meter.galaxyActive ? 'Galaxy ' + meter.galaxyRemainingSeconds + 's' : 'Galaxy';
      } catch {
        score.textContent = '--';
        fill.style.width = '0%';
        galaxy.classList.remove('active');
        galaxy.textContent = 'Galaxy';
      }
    }

    refresh();
    setInterval(refresh, 500);
  </script>
</body>
</html>`;
}

function controlsHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Blur Bridge Controls</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #101112;
      --panel: rgba(20, 22, 24, 0.94);
      --line: rgba(255,255,255,0.16);
      --ink: #fffaf0;
      --muted: rgba(255,250,240,0.68);
      --live: #ff4b35;
      --standby: #78ffb0;
    }
    html, body {
      margin: 0;
      min-height: 100%;
      background:
        radial-gradient(circle at 18% 12%, rgba(255,75,53,0.22), transparent 34%),
        radial-gradient(circle at 82% 88%, rgba(120,255,176,0.14), transparent 36%),
        var(--bg);
      color: var(--ink);
      font-family: "Bahnschrift", "Segoe UI", sans-serif;
    }
    main {
      width: min(94vw, 760px);
      margin: 0 auto;
      padding: 28px 0;
    }
    .panel {
      border: 1px solid var(--line);
      border-radius: 18px;
      background: var(--panel);
      box-shadow: 0 24px 70px rgba(0,0,0,0.42);
      padding: 22px;
    }
    h1 {
      margin: 0 0 6px;
      font-size: 24px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    .sub {
      margin: 0 0 18px;
      color: var(--muted);
      font-size: 14px;
    }
    .buttons {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }
    button {
      min-height: 104px;
      border: 0;
      border-radius: 16px;
      color: #08100d;
      font: inherit;
      font-size: 24px;
      font-weight: 900;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      cursor: pointer;
      box-shadow: inset 0 -8px 18px rgba(0,0,0,0.2), 0 12px 26px rgba(0,0,0,0.28);
    }
    button:disabled {
      cursor: wait;
      filter: grayscale(0.5);
      opacity: 0.72;
    }
    .live {
      background: linear-gradient(135deg, #fff0b8, var(--live));
    }
    .standby {
      background: linear-gradient(135deg, #d8ffe7, var(--standby));
    }
    .debug {
      margin-top: 18px;
      padding-top: 18px;
      border-top: 1px solid var(--line);
    }
    .scale {
      margin-top: 18px;
      padding-top: 18px;
      border-top: 1px solid var(--line);
    }
    h2 {
      margin: 0 0 6px;
      font-size: 15px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    .hint {
      margin: 0 0 12px;
      color: var(--muted);
      font-size: 13px;
      line-height: 1.35;
    }
    .debugGrid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
    }
    .debugGrid button {
      min-height: 68px;
      font-size: 15px;
      letter-spacing: 0.05em;
      color: var(--ink);
      background: rgba(255,255,255,0.1);
      border: 1px solid var(--line);
      box-shadow: none;
    }
    .debugGrid button:hover {
      background: rgba(255,255,255,0.16);
    }
    .scaleAction {
      min-height: 48px;
      width: 100%;
      margin-top: 10px;
      color: var(--ink);
      background: rgba(255,255,255,0.1);
      border: 1px solid var(--line);
      box-shadow: none;
      font-size: 15px;
    }
    .inputs {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      margin: 0 0 10px;
    }
    label {
      display: grid;
      gap: 5px;
      color: var(--muted);
      font-size: 11px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    input {
      width: 100%;
      box-sizing: border-box;
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 10px 11px;
      color: var(--ink);
      background: rgba(0,0,0,0.32);
      font: inherit;
      font-size: 16px;
      outline: none;
    }
    input:focus {
      border-color: rgba(255,250,240,0.46);
    }
    .status {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
      margin-top: 18px;
    }
    .tile {
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 12px;
      background: rgba(255,255,255,0.06);
    }
    .label {
      color: var(--muted);
      font-size: 11px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    .value {
      margin-top: 6px;
      font-size: 22px;
      font-weight: 900;
    }
    .message {
      min-height: 22px;
      margin-top: 16px;
      color: var(--muted);
      font-size: 14px;
    }
    .event {
      margin-top: 10px;
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 12px;
      color: var(--muted);
      background: rgba(0,0,0,0.24);
      font-family: "Cascadia Mono", Consolas, monospace;
      font-size: 12px;
      line-height: 1.35;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .scaleReadout {
      margin-top: 10px;
      color: var(--muted);
      font-size: 13px;
      line-height: 1.4;
    }
    .activity {
      margin-top: 18px;
      padding-top: 18px;
      border-top: 1px solid var(--line);
    }
    .activityGrid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }
    .feed {
      min-height: 174px;
      border: 1px solid var(--line);
      border-radius: 14px;
      padding: 12px;
      background: rgba(255,255,255,0.045);
      overflow: hidden;
    }
    .feed.galaxyFeed {
      min-height: 72px;
      margin-top: 12px;
      padding: 10px 12px;
    }
    .feedTitle {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 8px;
      color: var(--muted);
      font-size: 11px;
      font-weight: 900;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    .feedList {
      display: grid;
      gap: 7px;
    }
    .feedItem {
      display: grid;
      grid-template-columns: auto 1fr auto;
      gap: 8px;
      align-items: baseline;
      border-radius: 9px;
      padding: 7px 8px;
      background: rgba(0,0,0,0.22);
      color: var(--ink);
      animation: slideIn 260ms ease both;
    }
    .feedItem small {
      color: var(--muted);
      font-size: 11px;
    }
    .feedItem strong {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 13px;
    }
    .feedItem .chip {
      color: #0d1110;
      border-radius: 999px;
      padding: 3px 7px;
      background: var(--standby);
      font-size: 11px;
      font-weight: 900;
    }
    .feedItem.like .chip {
      background: #93d8ff;
    }
    .feedItem.follow .chip {
      background: #ffcf70;
    }
    .feedItem.gift .chip {
      background: #b7ffdc;
    }
    .emptyFeed {
      color: var(--muted);
      font-size: 13px;
    }
    @keyframes slideIn {
      from {
        opacity: 0;
        transform: translateY(-6px);
      }
      to {
        opacity: 1;
        transform: translateY(0);
      }
    }
    @media (max-width: 520px) {
      .buttons, .status, .debugGrid, .inputs, .activityGrid {
        grid-template-columns: 1fr;
      }
    }
  </style>
</head>
<body>
  <main>
    <section class="panel">
      <h1>Blur Controls</h1>
      <p class="sub">Private operator buttons for the blur beta bridge.</p>
      <div class="buttons">
        <button id="goLive" class="live" type="button">Go Live</button>
        <button id="standby" class="standby" type="button">Standby</button>
      </div>
      <div class="scale">
        <h2>Working Scale</h2>
        <p class="hint">Change how many real events it takes to move the blur. Values apply immediately until the bridge restarts.</p>
        <div class="inputs">
          <label>
            Likes per -10
            <input id="likesPerStep" type="number" min="1" max="100000" value="100" />
          </label>
          <label>
            Follows per +5
            <input id="followsPerStep" type="number" min="1" max="100000" value="1" />
          </label>
        </div>
        <button id="saveScale" class="scaleAction" type="button">Save Scale</button>
        <div id="scaleReadout" class="scaleReadout">Scale loading...</div>
      </div>
      <div class="debug">
        <h2>Debug Events</h2>
        <p class="hint">These call the same /event route TikFinity uses. Each click simulates one full scaled step.</p>
        <div class="inputs">
          <label>
            Repeat
            <input id="repeat" type="number" min="1" max="20" value="1" />
          </label>
          <label>
            Gift Name
            <input id="giftName" type="text" value="Galaxy" />
          </label>
        </div>
        <div class="debugGrid">
          <button id="debugFollow" type="button">Follow Step</button>
          <button id="debugLike" type="button">Like Step</button>
          <button id="debugGalaxy" type="button">Galaxy Clear</button>
        </div>
      </div>
      <div class="status" aria-live="polite">
        <div class="tile">
          <div class="label">Mode</div>
          <div id="mode" class="value">--</div>
        </div>
        <div class="tile">
          <div class="label">Blur</div>
          <div id="score" class="value">--%</div>
        </div>
        <div class="tile">
          <div class="label">Galaxy</div>
          <div id="galaxy" class="value">--</div>
        </div>
      </div>
      <div class="activity">
        <h2>Recent Calls</h2>
        <p class="hint">Live bridge feed. Likes flow left, follows flow right, and gifts/Galaxy calls stay in the small strip below.</p>
        <div class="activityGrid">
          <div class="feed">
            <div class="feedTitle"><span>Likes</span><span id="likeFeedCount">0</span></div>
            <div id="likeFeed" class="feedList"><div class="emptyFeed">No like calls yet.</div></div>
          </div>
          <div class="feed">
            <div class="feedTitle"><span>Follows</span><span id="followFeedCount">0</span></div>
            <div id="followFeed" class="feedList"><div class="emptyFeed">No follow calls yet.</div></div>
          </div>
        </div>
        <div class="feed galaxyFeed">
          <div class="feedTitle"><span>Galaxy / Gifts</span><span id="galaxyFeedCount">0</span></div>
          <div id="galaxyFeed" class="feedList"><div class="emptyFeed">No gift calls yet.</div></div>
        </div>
      </div>
      <div id="message" class="message">Loading bridge status...</div>
      <div id="event" class="event">Last event: none</div>
    </section>
  </main>
  <script>
    const goLive = document.getElementById('goLive');
    const standby = document.getElementById('standby');
    const debugFollow = document.getElementById('debugFollow');
    const debugLike = document.getElementById('debugLike');
    const debugGalaxy = document.getElementById('debugGalaxy');
    const repeat = document.getElementById('repeat');
    const giftName = document.getElementById('giftName');
    const likesPerStep = document.getElementById('likesPerStep');
    const followsPerStep = document.getElementById('followsPerStep');
    const saveScale = document.getElementById('saveScale');
    const scaleReadout = document.getElementById('scaleReadout');
    const mode = document.getElementById('mode');
    const score = document.getElementById('score');
    const galaxy = document.getElementById('galaxy');
    const message = document.getElementById('message');
    const eventBox = document.getElementById('event');
    const likeFeed = document.getElementById('likeFeed');
    const followFeed = document.getElementById('followFeed');
    const galaxyFeed = document.getElementById('galaxyFeed');
    const likeFeedCount = document.getElementById('likeFeedCount');
    const followFeedCount = document.getElementById('followFeedCount');
    const galaxyFeedCount = document.getElementById('galaxyFeedCount');
    let latestStatus = null;

    async function post(path, label) {
      setBusy(true);
      try {
        const response = await fetch(path, { method: 'POST', cache: 'no-store' });
        const data = await response.json();
        if (!response.ok || !data.ok) throw new Error(data.error || data.sync?.error || response.statusText);
        update(data);
        message.textContent = label + ' ok.';
      } catch (error) {
        message.textContent = label + ' failed: ' + error.message;
      } finally {
        setBusy(false);
      }
    }

    async function sendDebugEvent(kind) {
      setBusy(true);
      try {
        const times = Math.max(1, Math.min(20, Number.parseInt(repeat.value || '1', 10) || 1));
        let data = null;
        for (let i = 0; i < times; i += 1) {
          const path = debugEventPath(kind, i + 1);
          const response = await fetch(path, { method: 'POST', cache: 'no-store' });
          data = await response.json();
          if (!response.ok || !data.ok) throw new Error(data.error || data.sync?.error || response.statusText);
        }
        update(data);
        showEvent(data);
        message.textContent = kind + ' debug event ok' + (times > 1 ? ' x' + times : '') + '.';
      } catch (error) {
        message.textContent = kind + ' debug event failed: ' + error.message;
      } finally {
        setBusy(false);
      }
    }

    async function saveScaleSettings() {
      setBusy(true);
      try {
        const response = await fetch('/scale', {
          method: 'POST',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            likesPerStep: Number.parseInt(likesPerStep.value || '100', 10) || 100,
            followsPerStep: Number.parseInt(followsPerStep.value || '1', 10) || 1,
          }),
        });
        const data = await response.json();
        if (!response.ok || !data.ok) throw new Error(data.error || response.statusText);
        update(data);
        showEvent(data);
        message.textContent = 'Scale saved.';
      } catch (error) {
        message.textContent = 'Scale save failed: ' + error.message;
      } finally {
        setBusy(false);
      }
    }

    function debugEventPath(kind, index) {
      const params = new URLSearchParams({
        username: 'debug-control',
        displayName: 'Debug Control',
        debug: '1',
        n: String(index),
      });
      if (kind === 'follow') params.set('type', 'follow');
      if (kind === 'follow') params.set('count', String(currentScale().followsPerStep));
      if (kind === 'like') {
        params.set('type', 'like');
        params.set('count', String(currentScale().likesPerStep));
      }
      if (kind === 'galaxy') {
        params.set('type', 'gift');
        params.set('giftName', giftName.value.trim() || 'Galaxy');
        params.set('count', '1');
      }
      return '/event?' + params.toString();
    }

    async function refresh() {
      try {
        const response = await fetch('/status', { cache: 'no-store' });
        const data = await response.json();
        update(data);
      } catch (error) {
        mode.textContent = 'offline';
        score.textContent = '--%';
        galaxy.textContent = '--';
        message.textContent = 'Bridge status failed: ' + error.message;
      }
    }

    function update(data) {
      latestStatus = data;
      mode.textContent = data.mode || '--';
      score.textContent = String(data.meter?.percent ?? '--') + '%';
      galaxy.textContent = data.meter?.galaxyActive ? String(data.meter.galaxyRemainingSeconds) + 's' : 'ready';
      updateScale(data);
      updateDashboard(data);
      if (data.meter?.lastEventLabel) {
        eventBox.textContent = 'Last event: ' + data.meter.lastEventLabel;
      }
    }

    function updateScale(data) {
      const scale = data.meter?.scale || data.scale || data.config || {};
      if (document.activeElement !== likesPerStep && scale.likesPerStep) {
        likesPerStep.value = scale.likesPerStep;
      }
      if (document.activeElement !== followsPerStep && scale.followsPerStep) {
        followsPerStep.value = scale.followsPerStep;
      }
      if (scale.likesPerStep && scale.followsPerStep) {
        scaleReadout.textContent =
          'Likes: ' + (scale.likeProgress ?? 0) + '/' + scale.likesPerStep +
          ' toward ' + (scale.likeDelta ?? -10) +
          ' | Follows: ' + (scale.followProgress ?? 0) + '/' + scale.followsPerStep +
          ' toward +' + Math.abs(scale.followDelta ?? 5);
      }
    }

    function updateDashboard(data) {
      const dashboard = data.dashboard || data.meter?.dashboard || {};
      renderFeed(likeFeed, likeFeedCount, dashboard.likes || [], 'like', 'No like calls yet.');
      renderFeed(followFeed, followFeedCount, dashboard.follows || [], 'follow', 'No follow calls yet.');
      renderFeed(galaxyFeed, galaxyFeedCount, dashboard.galaxies || [], 'gift', 'No gift calls yet.', 5);
    }

    function renderFeed(container, counter, items, kind, emptyText, limit = 7) {
      counter.textContent = String(items.length);
      container.replaceChildren();
      if (!items.length) {
        const empty = document.createElement('div');
        empty.className = 'emptyFeed';
        empty.textContent = emptyText;
        container.appendChild(empty);
        return;
      }

      for (const item of items.slice(0, limit)) {
        const row = document.createElement('div');
        row.className = 'feedItem ' + kind;
        const time = document.createElement('small');
        time.textContent = formatTime(item.at);
        const name = document.createElement('strong');
        name.textContent = feedTitle(item);
        const chip = document.createElement('span');
        chip.className = 'chip';
        chip.textContent = feedChip(item);
        row.append(time, name, chip);
        container.appendChild(row);
      }
    }

    function feedTitle(item) {
      if (item.type === 'gift') {
        return (item.giftName || 'Gift') + ' from ' + (item.displayName || 'viewer');
      }
      return item.displayName || 'viewer';
    }

    function feedChip(item) {
      if (item.type === 'gift') {
        return item.changes?.includes('galaxy_clear') ? 'clear' : 'gift';
      }
      const count = Number(item.count || 1);
      return (item.type === 'like' ? '+' : 'x') + count;
    }

    function formatTime(value) {
      try {
        return new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      } catch {
        return '--:--';
      }
    }

    function currentScale() {
      const scale = latestStatus?.meter?.scale || latestStatus?.scale || latestStatus?.config || {};
      return {
        likesPerStep: Math.max(1, Number.parseInt(likesPerStep.value || scale.likesPerStep || '100', 10) || 100),
        followsPerStep: Math.max(1, Number.parseInt(followsPerStep.value || scale.followsPerStep || '1', 10) || 1),
      };
    }

    function setBusy(busy) {
      goLive.disabled = busy;
      standby.disabled = busy;
      debugFollow.disabled = busy;
      debugLike.disabled = busy;
      debugGalaxy.disabled = busy;
      saveScale.disabled = busy;
    }

    function showEvent(data) {
      const payload = {
        event: data.event,
        changes: data.changes,
        mode: data.mode,
        score: data.meter?.score,
        galaxyActive: data.meter?.galaxyActive,
        scale: data.meter?.scale || data.scale,
        lastEvent: data.meter?.lastEventLabel,
        sync: data.sync?.reason || data.sync?.error || data.sync?.stage,
      };
      eventBox.textContent = JSON.stringify(payload, null, 2);
    }

    goLive.addEventListener('click', () => post('/go-live', 'Go live'));
    standby.addEventListener('click', () => post('/standby', 'Standby'));
    saveScale.addEventListener('click', saveScaleSettings);
    debugFollow.addEventListener('click', () => sendDebugEvent('follow'));
    debugLike.addEventListener('click', () => sendDebugEvent('like'));
    debugGalaxy.addEventListener('click', () => sendDebugEvent('galaxy'));
    refresh();
    setInterval(refresh, 1000);
  </script>
</body>
</html>`;
}

function writeJson(response, statusCode, payload) {
  response.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8' });
  response.end(`${JSON.stringify(payload, null, 2)}\n`);
}

function writeHtml(response, statusCode, html) {
  response.writeHead(statusCode, { 'content-type': 'text/html; charset=utf-8' });
  response.end(html);
}

function log(type, payload) {
  const entry = { at: new Date().toISOString(), type, ...payload };
  const line = JSON.stringify(entry);
  console.log(line);
  try {
    fs.mkdirSync(path.dirname(runtime.logFilePath), { recursive: true });
    fs.appendFileSync(runtime.logFilePath, `${line}\n`, 'utf8');
  } catch (error) {
    console.error(JSON.stringify({ at: new Date().toISOString(), type: 'bridge.log_file_failed', error: error.message }));
  }
}

function defaultLogFilePath() {
  const date = new Date().toISOString().slice(0, 10);
  return path.join(process.cwd(), 'logs', 'blur-bridge', `blur-bridge-${date}.jsonl`);
}

function envString(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

function envInt(name, fallback, min, max) {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function clampRuntimeInt(value, fallback, min, max) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function envBool(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}
