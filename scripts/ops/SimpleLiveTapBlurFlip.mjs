export const SIMPLE_LIVETAP_DEFAULT_CONFIG = Object.freeze({
  enabled: false,
  likesPerFlip: 500,
  flipCooldownMs: 8000,
  followsPerBlur: 1,
  blurDurationMs: 5000,
  blurCooldownMs: 0,
  blurStage: 100,
});

export function normalizeSimpleLiveTapConfig(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  return {
    enabled: booleanFlag(source.enabled, SIMPLE_LIVETAP_DEFAULT_CONFIG.enabled),
    likesPerFlip: boundedInt(source.likesPerFlip, 1, 1000000, SIMPLE_LIVETAP_DEFAULT_CONFIG.likesPerFlip),
    flipCooldownMs: boundedInt(source.flipCooldownMs, 0, 3600000, SIMPLE_LIVETAP_DEFAULT_CONFIG.flipCooldownMs),
    followsPerBlur: boundedInt(source.followsPerBlur, 1, 100000, SIMPLE_LIVETAP_DEFAULT_CONFIG.followsPerBlur),
    blurDurationMs: boundedInt(source.blurDurationMs, 1, 3600000, SIMPLE_LIVETAP_DEFAULT_CONFIG.blurDurationMs),
    blurCooldownMs: boundedInt(source.blurCooldownMs, 0, 3600000, SIMPLE_LIVETAP_DEFAULT_CONFIG.blurCooldownMs),
    blurStage: boundedInt(source.blurStage, 0, 100, SIMPLE_LIVETAP_DEFAULT_CONFIG.blurStage),
  };
}

export function createSimpleLiveTapState(nowMs = Date.now()) {
  const timestamp = isoTime(nowMs);
  return {
    likeProgress: 0,
    likesSeen: 0,
    flipsFired: 0,
    followProgress: 0,
    followsSeen: 0,
    blursFired: 0,
    lastFlipAtMs: 0,
    lastBlurAtMs: 0,
    blurActiveUntilMs: 0,
    lastAction: 'standby',
    lastActionAt: timestamp,
    lastBlockedReason: '',
    updatedAt: timestamp,
  };
}

export function applySimpleLiveTapEvent(state, rawEvent = {}, configInput = {}, nowMs = Date.now()) {
  const config = normalizeSimpleLiveTapConfig(configInput);
  const event = normalizeSimpleEvent(rawEvent);
  let next = normalizeSimpleLiveTapState(state, nowMs);
  const actions = [];
  const blocked = [];

  const expiry = expireSimpleLiveTapBlur(next, nowMs);
  next = expiry.state;
  actions.push(...expiry.actions);

  if (!config.enabled) {
    return recordSimpleDecision(next, {
      action: 'blocked',
      reason: 'disabled',
      event,
      actions,
      blocked: ['disabled'],
      nowMs,
    });
  }

  if (event.type === 'like') {
    next.likesSeen += event.count;
    next.likeProgress += event.count;
    while (next.likeProgress >= config.likesPerFlip) {
      if (cooldownActive(next.lastFlipAtMs, config.flipCooldownMs, nowMs)) {
        blocked.push('flip_cooldown');
        break;
      }
      next.likeProgress -= config.likesPerFlip;
      next.flipsFired += 1;
      next.lastFlipAtMs = nowMs;
      actions.push({
        type: 'flip',
        command: 'FLIP_SCREEN',
        reason: 'livetap-like-flip',
      });
      if (config.flipCooldownMs > 0) break;
    }
    return recordSimpleDecision(next, {
      action: actions.some((entry) => entry.type === 'flip') ? 'flip_screen' : 'like_counted',
      reason: blocked[0] || '',
      event,
      actions,
      blocked,
      nowMs,
    });
  }

  if (event.type === 'follow') {
    next.followsSeen += event.count;
    next.followProgress += event.count;
    while (next.followProgress >= config.followsPerBlur) {
      if (cooldownActive(next.lastBlurAtMs, config.blurCooldownMs, nowMs)) {
        blocked.push('blur_cooldown');
        break;
      }
      next.followProgress -= config.followsPerBlur;
      next.blursFired += 1;
      next.lastBlurAtMs = nowMs;
      next.blurActiveUntilMs = nowMs + config.blurDurationMs;
      actions.push({
        type: 'set_blur',
        command: `SET_STAGE ${config.blurStage}`,
        stage: config.blurStage,
        durationMs: config.blurDurationMs,
        reason: 'livetap-follow-blur',
      });
      if (config.blurCooldownMs > 0) break;
    }
    return recordSimpleDecision(next, {
      action: actions.some((entry) => entry.type === 'set_blur') ? 'set_blur' : 'follow_counted',
      reason: blocked[0] || '',
      event,
      actions,
      blocked,
      nowMs,
    });
  }

  return recordSimpleDecision(next, {
    action: 'ignored',
    reason: 'unsupported_event',
    event,
    actions,
    blocked,
    nowMs,
  });
}

export function expireSimpleLiveTapBlur(state, nowMs = Date.now()) {
  const next = normalizeSimpleLiveTapState(state, nowMs);
  if (next.blurActiveUntilMs <= 0 || nowMs < next.blurActiveUntilMs) {
    return { state: next, actions: [] };
  }
  next.blurActiveUntilMs = 0;
  next.lastAction = 'clear_blur';
  next.lastActionAt = isoTime(nowMs);
  next.updatedAt = next.lastActionAt;
  return {
    state: next,
    actions: [{
      type: 'clear_blur',
      command: 'SET_STAGE 0',
      stage: 0,
      reason: 'livetap-follow-blur-expired',
    }],
  };
}

export function simpleLiveTapPublicSnapshot(state, configInput = {}, nowMs = Date.now()) {
  const config = normalizeSimpleLiveTapConfig(configInput);
  const current = normalizeSimpleLiveTapState(state, nowMs);
  const remainingMs = current.blurActiveUntilMs > nowMs ? current.blurActiveUntilMs - nowMs : 0;
  return {
    enabled: config.enabled,
    soleOverlayOwner: config.enabled,
    commandOwner: config.enabled ? 'simple_livetap' : 'full_blur_brain',
    cadences: {
      likesPerFlip: config.likesPerFlip,
      flipCooldownMs: config.flipCooldownMs,
      followsPerBlur: config.followsPerBlur,
      blurDurationMs: config.blurDurationMs,
      blurCooldownMs: config.blurCooldownMs,
      blurStage: config.blurStage,
    },
    counts: {
      likesSeen: current.likesSeen,
      likeProgress: current.likeProgress,
      flipsFired: current.flipsFired,
      followsSeen: current.followsSeen,
      followProgress: current.followProgress,
      blursFired: current.blursFired,
    },
    activeBlur: {
      active: remainingMs > 0,
      remainingMs,
      stage: remainingMs > 0 ? config.blurStage : 0,
      expiresAtMs: remainingMs > 0 ? current.blurActiveUntilMs : 0,
    },
    lastAction: current.lastAction,
    lastActionAt: current.lastActionAt,
    lastBlockedReason: current.lastBlockedReason,
    updatedAt: current.updatedAt,
  };
}

export function normalizeSimpleLiveTapState(state, nowMs = Date.now()) {
  const source = state && typeof state === 'object' ? state : {};
  const timestamp = isoTime(nowMs);
  return {
    likeProgress: boundedInt(source.likeProgress, 0, Number.MAX_SAFE_INTEGER, 0),
    likesSeen: boundedInt(source.likesSeen, 0, Number.MAX_SAFE_INTEGER, 0),
    flipsFired: boundedInt(source.flipsFired, 0, Number.MAX_SAFE_INTEGER, 0),
    followProgress: boundedInt(source.followProgress, 0, Number.MAX_SAFE_INTEGER, 0),
    followsSeen: boundedInt(source.followsSeen, 0, Number.MAX_SAFE_INTEGER, 0),
    blursFired: boundedInt(source.blursFired, 0, Number.MAX_SAFE_INTEGER, 0),
    lastFlipAtMs: boundedInt(source.lastFlipAtMs, 0, Number.MAX_SAFE_INTEGER, 0),
    lastBlurAtMs: boundedInt(source.lastBlurAtMs, 0, Number.MAX_SAFE_INTEGER, 0),
    blurActiveUntilMs: boundedInt(source.blurActiveUntilMs, 0, Number.MAX_SAFE_INTEGER, 0),
    lastAction: safeText(source.lastAction, 48) || 'standby',
    lastActionAt: safeText(source.lastActionAt, 40) || timestamp,
    lastBlockedReason: safeText(source.lastBlockedReason, 80),
    updatedAt: safeText(source.updatedAt, 40) || timestamp,
  };
}

function recordSimpleDecision(state, decision) {
  const next = { ...state };
  const action = safeText(decision.action, 48) || 'updated';
  const reason = safeText(decision.reason, 80);
  next.lastAction = action;
  next.lastActionAt = isoTime(decision.nowMs);
  next.lastBlockedReason = reason;
  next.updatedAt = next.lastActionAt;
  return {
    state: next,
    event: decision.event,
    actions: decision.actions,
    blocked: decision.blocked,
    action,
    reason,
  };
}

function normalizeSimpleEvent(input = {}) {
  const type = String(input?.type ?? input?.eventType ?? input?.event ?? input?.kind ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s.-]+/g, '_');
  const normalizedType = type === 'likes' || type === 'viewer_like' || type === 'intake_viewer_like'
    ? 'like'
    : type === 'viewer_follow' || type === 'intake_viewer_follow'
      ? 'follow'
      : type;
  return {
    type: normalizedType,
    count: boundedInt(input?.count ?? input?.likeCount ?? input?.amount, 1, 1000000, 1),
  };
}

function cooldownActive(lastAtMs, cooldownMs, nowMs) {
  return cooldownMs > 0 && lastAtMs > 0 && nowMs - lastAtMs < cooldownMs;
}

function boundedInt(value, min, max, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

function booleanFlag(value, fallback = false) {
  if (typeof value === 'boolean') return value;
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function safeText(value, maxLength) {
  return String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLength);
}

function isoTime(nowMs) {
  return new Date(Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()).toISOString();
}
