import { describe, expect, it } from 'vitest';
import {
  SIMPLE_LIVETAP_DEFAULT_CONFIG,
  applySimpleLiveTapEvent,
  createSimpleLiveTapState,
  expireSimpleLiveTapBlur,
  normalizeSimpleLiveTapConfig,
  simpleLiveTapPublicSnapshot,
} from './SimpleLiveTapBlurFlip.mjs';

const BASE_TIME = Date.parse('2026-06-25T12:00:00Z');

describe('Simple LiveTap Blur + Flip rules', () => {
  it('defaults disabled with release-test cadences', () => {
    expect(normalizeSimpleLiveTapConfig()).toEqual(SIMPLE_LIVETAP_DEFAULT_CONFIG);
  });

  it('accumulates like deltas and flips on cadence', () => {
    const config = { enabled: true, likesPerFlip: 500, flipCooldownMs: 0 };
    const first = applySimpleLiveTapEvent(createSimpleLiveTapState(BASE_TIME), { type: 'like', count: 499 }, config, BASE_TIME);
    const second = applySimpleLiveTapEvent(first.state, { type: 'like', count: 1 }, config, BASE_TIME + 1000);

    expect(first.actions).toEqual([]);
    expect(first.state.likeProgress).toBe(499);
    expect(second.actions).toEqual([expect.objectContaining({ type: 'flip', command: 'FLIP_SCREEN' })]);
    expect(second.state.likeProgress).toBe(0);
    expect(second.state.flipsFired).toBe(1);
  });

  it('keeps pending likes during flip cooldown and fires after cooldown', () => {
    const config = { enabled: true, likesPerFlip: 100, flipCooldownMs: 8000 };
    const first = applySimpleLiveTapEvent(createSimpleLiveTapState(BASE_TIME), { type: 'like', count: 100 }, config, BASE_TIME);
    const blocked = applySimpleLiveTapEvent(first.state, { type: 'like', count: 100 }, config, BASE_TIME + 1000);
    const fired = applySimpleLiveTapEvent(blocked.state, { type: 'like', count: 1 }, config, BASE_TIME + 8000);

    expect(first.actions).toHaveLength(1);
    expect(blocked.actions).toEqual([]);
    expect(blocked.blocked).toContain('flip_cooldown');
    expect(blocked.state.likeProgress).toBe(100);
    expect(fired.actions).toEqual([expect.objectContaining({ type: 'flip' })]);
    expect(fired.state.likeProgress).toBe(1);
    expect(fired.state.flipsFired).toBe(2);
  });

  it('triggers follow blur for configured duration and expires to clear', () => {
    const config = { enabled: true, followsPerBlur: 2, blurStage: 90, blurDurationMs: 5000 };
    const first = applySimpleLiveTapEvent(createSimpleLiveTapState(BASE_TIME), { type: 'follow', count: 1 }, config, BASE_TIME);
    const second = applySimpleLiveTapEvent(first.state, { type: 'follow', count: 1 }, config, BASE_TIME + 1000);
    const notExpired = expireSimpleLiveTapBlur(second.state, BASE_TIME + 4000);
    const expired = expireSimpleLiveTapBlur(second.state, BASE_TIME + 6000);

    expect(first.actions).toEqual([]);
    expect(first.state.followProgress).toBe(1);
    expect(second.actions).toEqual([expect.objectContaining({ type: 'set_blur', command: 'SET_STAGE 90', stage: 90 })]);
    expect(second.state.followProgress).toBe(0);
    expect(second.state.blurActiveUntilMs).toBe(BASE_TIME + 6000);
    expect(notExpired.actions).toEqual([]);
    expect(expired.actions).toEqual([expect.objectContaining({ type: 'clear_blur', command: 'SET_STAGE 0', stage: 0 })]);
  });

  it('respects follow blur cooldown and preserves pending follows', () => {
    const config = { enabled: true, followsPerBlur: 1, blurCooldownMs: 10000, blurDurationMs: 5000 };
    const first = applySimpleLiveTapEvent(createSimpleLiveTapState(BASE_TIME), { type: 'follow', count: 1 }, config, BASE_TIME);
    const blocked = applySimpleLiveTapEvent(first.state, { type: 'follow', count: 1 }, config, BASE_TIME + 1000);
    const fired = applySimpleLiveTapEvent(blocked.state, { type: 'follow', count: 1 }, config, BASE_TIME + 10000);

    expect(first.actions).toEqual([expect.objectContaining({ type: 'set_blur' })]);
    expect(blocked.actions).toEqual([]);
    expect(blocked.blocked).toContain('blur_cooldown');
    expect(blocked.state.followProgress).toBe(1);
    expect(fired.actions).toEqual([
      expect.objectContaining({ type: 'clear_blur' }),
      expect.objectContaining({ type: 'set_blur' }),
    ]);
    expect(fired.state.followProgress).toBe(1);
    expect(fired.state.blursFired).toBe(2);
  });

  it('does nothing while disabled and exposes sanitized public status', () => {
    const result = applySimpleLiveTapEvent(createSimpleLiveTapState(BASE_TIME), { type: 'like', count: 500, username: 'viewer' }, {}, BASE_TIME);
    const snapshot = simpleLiveTapPublicSnapshot(result.state, {}, BASE_TIME);

    expect(result.actions).toEqual([]);
    expect(result.reason).toBe('disabled');
    expect(snapshot.enabled).toBe(false);
    expect(snapshot.commandOwner).toBe('full_blur_brain');
    expect(JSON.stringify(snapshot)).not.toMatch(/viewer|token|secret|payload/i);
  });
});
