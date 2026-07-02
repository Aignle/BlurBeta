export const DEFAULT_CONFIG = {
  maxScore: 100,
  maxStage: 100,
  initialScore: 70,
  galaxyGiftName: 'Galaxy',
  galaxyClearMs: 30000,
  afterGalaxyScore: 70,
  followDelta: 5,
  likeDelta: -10,
  followsPerStep: 1,
  likesPerStep: 100,
  decayDelta: 0,
  decayIntervalMs: 60000,
  giftDeltas: {},
};

export const BRIDGE_MODES = ['off', 'blur', 'fortnite_action_wheel', 'minecraft_roulette'];

export function createInitialState(nowMs = Date.now(), config = DEFAULT_CONFIG) {
  const timestamp = new Date(nowMs).toISOString();
  return {
    deg_score: clampInt(config.initialScore ?? DEFAULT_CONFIG.initialScore, 0, config.maxScore ?? DEFAULT_CONFIG.maxScore),
    galaxy_active: false,
    galaxy_clear_until: 0,
    follow_count: 0,
    like_count: 0,
    follow_progress: 0,
    like_progress: 0,
    last_sent_stage: null,
    next_decay_at: nowMs + (config.decayIntervalMs ?? DEFAULT_CONFIG.decayIntervalMs),
    last_event_type: 'startup',
    last_event_label: 'startup',
    last_event_at: timestamp,
    last_update_at: timestamp,
  };
}

export function normalizeMode(value) {
  const normalized = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (normalized === 'fortnite' || normalized === 'action_wheel') return 'fortnite_action_wheel';
  if (normalized === 'minecraft' || normalized === 'roulette') return 'minecraft_roulette';
  if (BRIDGE_MODES.includes(normalized)) return normalized;
  return 'off';
}

export function routeEventForMode(mode, state, input, config = DEFAULT_CONFIG, nowMs = Date.now()) {
  const normalizedMode = normalizeMode(mode);
  const event = normalizeEvent(input);

  if (normalizedMode === 'blur') {
    return {
      mode: normalizedMode,
      outputKind: 'blur_overlay',
      handled: true,
      ...applyEvent(state, event, config, nowMs),
    };
  }

  if (normalizedMode === 'fortnite_action_wheel') {
    return {
      mode: normalizedMode,
      outputKind: 'future_fortnite_action_wheel',
      handled: true,
      state,
      event,
      changes: ['fortnite_stub_logged'],
      stage: mapScoreToStage(state?.deg_score ?? 0, config),
      forceSync: false,
      shouldSyncOverlay: false,
      message: 'Fortnite action wheel mode received event; gameplay hook is intentionally stubbed.',
    };
  }

  if (normalizedMode === 'minecraft_roulette') {
    return {
      mode: normalizedMode,
      outputKind: 'future_minecraft_roulette',
      handled: true,
      state,
      event,
      changes: ['minecraft_stub_logged'],
      stage: mapScoreToStage(state?.deg_score ?? 0, config),
      forceSync: false,
      shouldSyncOverlay: false,
      message: 'Minecraft roulette mode received event; gameplay hook is intentionally stubbed.',
    };
  }

  return {
    mode: 'off',
    outputKind: 'none',
    handled: true,
    state,
    event,
    changes: ['off_mode_logged'],
    stage: mapScoreToStage(state?.deg_score ?? 0, config),
    forceSync: false,
    shouldSyncOverlay: false,
    message: 'Bridge is off; event accepted and logged without output.',
  };
}

export function clampInt(value, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return min;
  }
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

export function mapScoreToStage(score, config = DEFAULT_CONFIG) {
  const maxScore = config.maxScore ?? DEFAULT_CONFIG.maxScore;
  const maxStage = config.maxStage ?? DEFAULT_CONFIG.maxStage;
  const clamped = clampInt(score, 0, maxScore);
  return clampInt(Math.round((clamped / maxScore) * maxStage), 0, maxStage);
}

export function parseGiftDeltas(value) {
  if (!value || !String(value).trim()) {
    return {};
  }

  const raw = String(value).trim();
  try {
    return normalizeGiftDeltas(JSON.parse(raw));
  } catch {
    const parsed = {};
    for (const pair of raw.split(',')) {
      const [name, delta] = pair.split(':');
      if (String(name ?? '').trim()) {
        parsed[String(name).trim()] = delta;
      }
    }
    return normalizeGiftDeltas(parsed);
  }
}

export function normalizeEvent(input = {}) {
  const source = input.payload && typeof input.payload === 'object' ? { ...input, ...input.payload } : input;
  const type = normalizeType(source.type ?? source.eventType ?? source.event ?? source.action ?? source.kind);
  const giftName = String(
    source.giftName ??
      source.giftname ??
      source.gift_name ??
      source.gift ??
      source.giftTitle ??
      source.gift_title ??
      source.name ??
      '',
  ).trim();

  return {
    type,
    giftName,
    count: clampInt(source.count ?? source.giftCount ?? source.repeatCount ?? source.amount ?? 1, 1, 1000),
  };
}

export function applyEvent(state, input, config = DEFAULT_CONFIG, nowMs = Date.now()) {
  const next = normalizeState(state, config, nowMs);
  const event = normalizeEvent(input);
  const changes = [];
  let forceSync = false;

  if (event.type === 'reset') {
    next.deg_score = 0;
    next.galaxy_active = false;
    next.galaxy_clear_until = 0;
    next.next_decay_at = nowMs + (config.decayIntervalMs ?? DEFAULT_CONFIG.decayIntervalMs);
    changes.push('reset');
    forceSync = true;
  } else if (isGalaxyGift(event, config)) {
    next.deg_score = 0;
    next.galaxy_active = true;
    next.galaxy_clear_until = nowMs + (config.galaxyClearMs ?? DEFAULT_CONFIG.galaxyClearMs);
    next.next_decay_at = next.galaxy_clear_until + (config.decayIntervalMs ?? DEFAULT_CONFIG.decayIntervalMs);
    changes.push('galaxy_clear');
    forceSync = true;
  } else if (next.galaxy_active) {
    changes.push('ignored_galaxy_active');
  } else if (event.type === 'follow') {
    applyScaledDelta(next, 'follow', event.count, config);
    changes.push(next.last_scaled_steps > 0 ? 'follow_delta' : 'follow_progress');
  } else if (event.type === 'like' || event.type === 'like_threshold') {
    applyScaledDelta(next, 'like', event.count, config);
    changes.push(next.last_scaled_steps > 0 ? 'like_delta' : 'like_progress');
  } else if (event.type === 'gift') {
    const delta = findGiftDelta(event.giftName, config.giftDeltas ?? {});
    if (delta > 0) {
      addScore(next, delta * event.count, config);
      changes.push('gift_delta');
    } else {
      changes.push('gift_ignored');
    }
  } else if (event.type === 'status') {
    changes.push('status_only');
  } else {
    changes.push('ignored_unknown');
  }

  stampState(next, event, changes, nowMs);
  const stage = mapScoreToStage(next.deg_score, config);
  return { state: next, event, changes, stage, forceSync, shouldSyncOverlay: true };
}

export function tickState(state, config = DEFAULT_CONFIG, nowMs = Date.now()) {
  const next = normalizeState(state, config, nowMs);
  const changes = [];
  let forceSync = false;

  if (next.galaxy_active) {
    if (nowMs >= next.galaxy_clear_until) {
      next.galaxy_active = false;
      next.galaxy_clear_until = 0;
      next.deg_score = clampInt(config.afterGalaxyScore ?? DEFAULT_CONFIG.afterGalaxyScore, 0, config.maxScore ?? DEFAULT_CONFIG.maxScore);
      next.next_decay_at = nowMs + (config.decayIntervalMs ?? DEFAULT_CONFIG.decayIntervalMs);
      changes.push('galaxy_expired');
      forceSync = true;
    } else {
      changes.push('galaxy_active_no_decay');
    }
  } else if (nowMs >= next.next_decay_at) {
    const interval = Math.max(1, config.decayIntervalMs ?? DEFAULT_CONFIG.decayIntervalMs);
    const decayDelta = config.decayDelta ?? DEFAULT_CONFIG.decayDelta;
    const steps = Math.floor((nowMs - next.next_decay_at) / interval) + 1;
    next.next_decay_at += steps * interval;
    if (decayDelta === 0) {
      changes.push('decay_disabled');
    } else {
      addScore(next, steps * decayDelta, config);
      changes.push(`decay_${steps}`);
    }
  } else {
    changes.push('no_decay_due');
  }

  if (!changes.includes('no_decay_due') && !changes.includes('galaxy_active_no_decay') && !changes.includes('decay_disabled')) {
    stampState(next, { type: 'timer' }, changes, nowMs);
  }
  const stage = mapScoreToStage(next.deg_score, config);
  return { state: next, changes, stage, forceSync };
}

export function shouldSendStage(state, stage, force = false) {
  if (force) {
    return { send: true, reason: 'forced' };
  }
  if (state.last_sent_stage === stage) {
    return { send: false, reason: 'duplicate_stage' };
  }
  return { send: true, reason: 'stage_changed' };
}

export async function sendWithRetry(sendFn, command, maxAttempts = 2) {
  const attempts = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await sendFn(command, attempt);
      const ok = !String(response ?? '').trim().startsWith('ERR');
      attempts.push({ attempt, ok, response: String(response ?? '').trim() });
      if (ok || attempt >= maxAttempts) {
        return { ok, command, attempts, response: String(response ?? '').trim() };
      }
    } catch (error) {
      attempts.push({ attempt, ok: false, error: error.message });
      if (attempt >= maxAttempts) {
        return { ok: false, command, attempts, error: error.message };
      }
    }
  }
}

function normalizeState(state, config, nowMs) {
  return {
    ...createInitialState(nowMs, config),
    ...state,
    deg_score: clampInt(
      state?.deg_score ?? config.initialScore ?? DEFAULT_CONFIG.initialScore,
      0,
      config.maxScore ?? DEFAULT_CONFIG.maxScore,
    ),
    galaxy_active: Boolean(state?.galaxy_active),
    galaxy_clear_until: clampInt(state?.galaxy_clear_until ?? 0, 0, Number.MAX_SAFE_INTEGER),
    follow_count: clampInt(state?.follow_count ?? 0, 0, Number.MAX_SAFE_INTEGER),
    like_count: clampInt(state?.like_count ?? 0, 0, Number.MAX_SAFE_INTEGER),
    follow_progress: clampInt(state?.follow_progress ?? 0, 0, Number.MAX_SAFE_INTEGER),
    like_progress: clampInt(state?.like_progress ?? 0, 0, Number.MAX_SAFE_INTEGER),
    last_sent_stage: state?.last_sent_stage ?? null,
    next_decay_at: clampInt(
      state?.next_decay_at ?? nowMs + (config.decayIntervalMs ?? DEFAULT_CONFIG.decayIntervalMs),
      0,
      Number.MAX_SAFE_INTEGER,
    ),
    last_event_type: state?.last_event_type ?? 'startup',
    last_event_label: state?.last_event_label ?? 'startup',
    last_event_at: state?.last_event_at ?? new Date(nowMs).toISOString(),
    last_update_at: state?.last_update_at ?? new Date(nowMs).toISOString(),
    last_scaled_steps: 0,
  };
}

function addScore(state, delta, config) {
  const parsedDelta = Number(delta);
  const safeDelta = Number.isFinite(parsedDelta) ? Math.trunc(parsedDelta) : 0;
  state.deg_score = clampInt(
    state.deg_score + safeDelta,
    0,
    config.maxScore ?? DEFAULT_CONFIG.maxScore,
  );
}

function applyScaledDelta(state, kind, count, config) {
  const safeCount = clampInt(count, 1, 1000);
  const progressKey = `${kind}_progress`;
  const countKey = `${kind}_count`;
  const threshold = kind === 'follow'
    ? clampInt(config.followsPerStep ?? DEFAULT_CONFIG.followsPerStep, 1, Number.MAX_SAFE_INTEGER)
    : clampInt(config.likesPerStep ?? DEFAULT_CONFIG.likesPerStep, 1, Number.MAX_SAFE_INTEGER);
  const delta = kind === 'follow'
    ? config.followDelta ?? DEFAULT_CONFIG.followDelta
    : config.likeDelta ?? DEFAULT_CONFIG.likeDelta;

  state[countKey] += safeCount;
  state[progressKey] += safeCount;
  const steps = Math.floor(state[progressKey] / threshold);
  state.last_scaled_steps = steps;
  if (steps <= 0) {
    return;
  }

  state[progressKey] -= steps * threshold;
  addScore(state, steps * delta, config);
}

function isGalaxyGift(event, config) {
  return event.type === 'gift' && normalizeName(event.giftName) === normalizeName(config.galaxyGiftName ?? DEFAULT_CONFIG.galaxyGiftName);
}

function findGiftDelta(giftName, giftDeltas) {
  const wanted = normalizeName(giftName);
  for (const [name, delta] of Object.entries(giftDeltas)) {
    if (normalizeName(name) === wanted) {
      return clampInt(delta, 0, DEFAULT_CONFIG.maxScore);
    }
  }
  return 0;
}

function normalizeGiftDeltas(input) {
  const output = {};
  for (const [name, delta] of Object.entries(input ?? {})) {
    const cleanName = String(name ?? '').trim();
    const cleanDelta = clampInt(delta, 0, DEFAULT_CONFIG.maxScore);
    if (cleanName && cleanDelta > 0) {
      output[cleanName] = cleanDelta;
    }
  }
  return output;
}

function stampState(state, event, changes, nowMs) {
  const timestamp = new Date(nowMs).toISOString();
  state.last_event_type = event.type;
  state.last_event_label = describeEvent(event, changes);
  state.last_event_at = timestamp;
  state.last_update_at = timestamp;
}

function describeEvent(event, changes) {
  if (changes.includes('galaxy_clear')) return `Galaxy clear (${event.giftName || 'gift'})`;
  if (changes.includes('follow_delta')) return 'Follow made blur worse';
  if (changes.includes('follow_progress')) return 'Follow counted';
  if (changes.includes('like_delta')) return 'Likes improved clarity';
  if (changes.includes('like_progress')) return 'Likes counted';
  if (changes.includes('gift_delta')) return `${event.giftName || 'Gift'} made blur worse`;
  if (changes.includes('galaxy_expired')) return 'Galaxy window expired';
  if (changes.includes('reset')) return 'Reset';
  return changes[0] ?? event.type ?? 'event';
}

function normalizeType(value) {
  const normalized = String(value ?? '').trim().toLowerCase().replace(/[\s.-]+/g, '_');
  if (normalized === 'viewer_follow' || normalized === 'intake_viewer_follow') return 'follow';
  if (normalized === 'viewer_like' || normalized === 'intake_viewer_like' || normalized === 'likes') return 'like';
  if (normalized === 'viewer_gift' || normalized === 'intake_viewer_gift') return 'gift';
  return normalized;
}

function normalizeName(value) {
  return String(value ?? '').trim().toLowerCase();
}
