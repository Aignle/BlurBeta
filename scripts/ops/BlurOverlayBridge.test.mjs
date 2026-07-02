import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_CONFIG,
  applyEvent,
  createInitialState,
  mapScoreToStage,
  normalizeMode,
  parseGiftDeltas,
  routeEventForMode,
  sendWithRetry,
  shouldSendStage,
  tickState,
} from './BlurOverlayBridge.lib.mjs';

const config = {
  ...DEFAULT_CONFIG,
  galaxyClearMs: 30000,
  decayIntervalMs: 5000,
  likesPerStep: 1,
  followsPerStep: 1,
  giftDeltas: {
    Rose: 1,
  },
};

describe('BlurOverlayBridge beta logic', () => {
  it('increments score for follow events', () => {
    const result = applyEvent(createInitialState(1000), { type: 'follow' }, config, 1000);
    expect(result.state.deg_score).toBe(75);
    expect(result.changes).toContain('follow_delta');
  });

  it('reduces score for like threshold events', () => {
    const result = applyEvent(createInitialState(1000), { type: 'like' }, config, 1000);
    expect(result.state.deg_score).toBe(60);
    expect(result.changes).toContain('like_delta');
  });

  it('clears score for Galaxy and blocks worsening during the clear window', () => {
    const starting = { ...createInitialState(1000), deg_score: 140 };
    const galaxy = applyEvent(starting, { type: 'gift', giftName: 'Galaxy' }, config, 1000);
    expect(galaxy.state.deg_score).toBe(0);
    expect(galaxy.state.galaxy_active).toBe(true);
    expect(galaxy.state.galaxy_clear_until).toBe(31000);
    expect(galaxy.forceSync).toBe(true);

    const follow = applyEvent(galaxy.state, { type: 'follow' }, config, 2000);
    expect(follow.state.deg_score).toBe(0);
    expect(follow.changes).toContain('ignored_galaxy_active');
  });

  it('sets score to the configured wow-factor value after Galaxy expires', () => {
    const galaxy = applyEvent(createInitialState(1000), { type: 'gift', giftName: 'Galaxy' }, config, 1000);
    const expired = tickState(galaxy.state, config, 31000);
    expect(expired.state.galaxy_active).toBe(false);
    expect(expired.state.deg_score).toBe(70);
    expect(expired.changes).toContain('galaxy_expired');
  });

  it('maps score 0..100 to overlay stage 0..100 and clamps values', () => {
    expect(mapScoreToStage(0, config)).toBe(0);
    expect(mapScoreToStage(50, config)).toBe(50);
    expect(mapScoreToStage(100, config)).toBe(100);
    expect(mapScoreToStage(999, config)).toBe(100);
    expect(mapScoreToStage(-50, config)).toBe(0);
  });

  it('suppresses duplicate stage sends unless forced', () => {
    const state = { ...createInitialState(1000), last_sent_stage: 3 };
    expect(shouldSendStage(state, 3, false)).toEqual({ send: false, reason: 'duplicate_stage' });
    expect(shouldSendStage(state, 3, true)).toEqual({ send: true, reason: 'forced' });
    expect(shouldSendStage(state, 4, false)).toEqual({ send: true, reason: 'stage_changed' });
  });

  it('retries TCP sends once after a failure', async () => {
    const attempts = [];
    const result = await sendWithRetry(async (command, attempt) => {
      attempts.push({ command, attempt });
      if (attempt === 1) {
        throw new Error('temporary socket failure');
      }
      return 'OK';
    }, 'SET_STAGE 2');

    expect(result.ok).toBe(true);
    expect(attempts).toHaveLength(2);
    expect(result.attempts[0].ok).toBe(false);
    expect(result.attempts[1].ok).toBe(true);
  });

  it('parses optional gift delta config', () => {
    expect(parseGiftDeltas('Rose:1, Finger Heart:3')).toEqual({ Rose: 1, 'Finger Heart': 3 });
    expect(parseGiftDeltas('{"Rose":1}')).toEqual({ Rose: 1 });
  });

  it('sets/normalizes bridge mode to blur', () => {
    expect(normalizeMode('blur')).toBe('blur');
    expect(normalizeMode('fortnite')).toBe('fortnite_action_wheel');
    expect(normalizeMode('minecraft')).toBe('minecraft_roulette');
    expect(normalizeMode('off')).toBe('off');
  });

  it('routes follow events to blur state only in blur mode', () => {
    const state = createInitialState(1000);
    const routed = routeEventForMode('blur', state, { type: 'follow' }, config, 1000);
    expect(routed.outputKind).toBe('blur_overlay');
    expect(routed.state.deg_score).toBe(75);
    expect(routed.shouldSyncOverlay).toBe(true);
  });

  it('documents standby and go-live controls', () => {
    const bridge = readFileSync(new URL('./BlurOverlayBridge.mjs', import.meta.url), 'utf8');
    const launcher = readFileSync(new URL('../oneclick/Start-Blur-Beta-LAN.cmd', import.meta.url), 'utf8');
    const hotkeys = readFileSync(new URL('./BlurBridgeHotkeys.ps1', import.meta.url), 'utf8');
    expect(bridge).toContain("url.pathname === '/meter.html'");
    expect(bridge).toContain("url.pathname === '/controls.html'");
    expect(bridge).toContain('<div class="kicker">Curse Blur</div>');
    expect(bridge).toContain('<div id="galaxy" class="galaxy">Galaxy</div>');
    expect(bridge).toContain('<button id="goLive" class="live" type="button">Go Live</button>');
    expect(bridge).toContain('<button id="standby" class="standby" type="button">Standby</button>');
    expect(bridge).toContain('<input id="likesPerStep" type="number"');
    expect(bridge).toContain('<input id="followsPerStep" type="number"');
    expect(bridge).toContain('<button id="saveScale" class="scaleAction" type="button">Save Scale</button>');
    expect(bridge).toContain('<button id="debugFollow" type="button">Follow Step</button>');
    expect(bridge).toContain('<button id="debugLike" type="button">Like Step</button>');
    expect(bridge).toContain('<button id="debugGalaxy" type="button">Galaxy Clear</button>');
    expect(bridge).toContain('<div id="likeFeed" class="feedList">');
    expect(bridge).toContain('<div id="followFeed" class="feedList">');
    expect(bridge).toContain('<div id="galaxyFeed" class="feedList">');
    expect(bridge).toContain('function updateDashboard(data)');
    expect(bridge).toContain('dashboard: dashboardPayload()');
    expect(bridge).toContain("url.pathname === '/scale'");
    expect(bridge).toContain("'Galaxy ' + meter.galaxyRemainingSeconds + 's'");
    expect(bridge).toContain("'logs', 'blur-bridge'");
    expect(bridge).toContain("url.pathname === '/standby'");
    expect(bridge).toContain("url.pathname === '/go-live'");
    expect(launcher).toContain('-InitialMode standby');
    expect(launcher).toContain('-EnableHotkeys');
    expect(hotkeys).toContain('F4 = go live');
    expect(hotkeys).toContain('F3 = standby');
  });

  it('documents Evan LiveTap handoff routes without local account defaults', () => {
    const bridge = readFileSync(new URL('./BlurOverlayBridge.mjs', import.meta.url), 'utf8');
    const simpleRules = readFileSync(new URL('./SimpleLiveTapBlurFlip.mjs', import.meta.url), 'utf8');
    const startLauncher = readFileSync(new URL('../oneclick/Start-Simple-LiveTap-Blur-Flip.cmd', import.meta.url), 'utf8');
    const checkLauncher = readFileSync(new URL('../oneclick/Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd', import.meta.url), 'utf8');
    const handoff = readFileSync(new URL('../../docs/EVAN_LIVETAP_HANDOFF.md', import.meta.url), 'utf8');

    expect(bridge).toContain("url.pathname === '/api/simple-livetap-status'");
    expect(bridge).toContain("url.pathname === '/perf-watch/state'");
    expect(bridge).toContain("url.pathname.match(/^\\/controls\\/simple-livetap\\/");
    expect(bridge).toContain('simple_livetap_native_overlay');
    expect(bridge).toContain('fullBlurBrainSkipped: true');
    expect(simpleRules).toContain('FLIP_SCREEN');
    expect(bridge).toContain('mutationAllowedSource');
    expect(startLauncher).toContain('Set BLUR_TIKTOK_USERNAMES to Evan');
    expect(startLauncher).not.toMatch(/kw_dabe|wild_dabe/);
    expect(checkLauncher).toContain('Default run is read-only');
    expect(handoff).toContain('BLUR_TIKTOK_USERNAMES=<evan_account_here>');
    expect(handoff).toContain('/api/simple-livetap-status');
    expect(handoff).toContain('does not include local `.env` files');
  });

  it('off mode accepts follow events without changing blur outputs', () => {
    const state = createInitialState(1000);
    const routed = routeEventForMode('off', state, { type: 'follow' }, config, 1000);
    expect(routed.outputKind).toBe('none');
    expect(routed.state.deg_score).toBe(70);
    expect(routed.shouldSyncOverlay).toBe(false);
    expect(routed.changes).toContain('off_mode_logged');
  });

  it('fortnite mode accepts/logs events without blur output', () => {
    const state = createInitialState(1000);
    const routed = routeEventForMode('fortnite_action_wheel', state, { type: 'gift', giftName: 'Galaxy' }, config, 1000);
    expect(routed.outputKind).toBe('future_fortnite_action_wheel');
    expect(routed.state.deg_score).toBe(70);
    expect(routed.shouldSyncOverlay).toBe(false);
    expect(routed.changes).toContain('fortnite_stub_logged');
  });

  it('minecraft mode accepts/logs events without blur output', () => {
    const state = createInitialState(1000);
    const routed = routeEventForMode('minecraft_roulette', state, { type: 'gift', giftName: 'Galaxy' }, config, 1000);
    expect(routed.outputKind).toBe('future_minecraft_roulette');
    expect(routed.state.deg_score).toBe(70);
    expect(routed.shouldSyncOverlay).toBe(false);
    expect(routed.changes).toContain('minecraft_stub_logged');
  });

  it('gift forwarder handles Galaxy by giftName in blur mode', () => {
    const state = { ...createInitialState(1000), deg_score: 120 };
    const routed = routeEventForMode('blur', state, { type: 'gift', giftName: 'Galaxy', count: 1 }, config, 1000);
    expect(routed.state.deg_score).toBe(0);
    expect(routed.state.galaxy_active).toBe(true);
    expect(routed.changes).toContain('galaxy_clear');
  });

  it('gift forwarder handles lowercase giftname aliases', () => {
    const state = { ...createInitialState(1000), deg_score: 85 };
    const routed = routeEventForMode('blur', state, { type: 'gift', giftname: 'Galaxy', count: 1 }, config, 1000);
    expect(routed.state.deg_score).toBe(0);
    expect(routed.state.galaxy_active).toBe(true);
    expect(routed.changes).toContain('galaxy_clear');
  });

  it('accumulates raw like counts until the configured clarity scale is reached', () => {
    const scaledConfig = { ...config, likesPerStep: 100 };
    const first = routeEventForMode('blur', createInitialState(1000), { type: 'like', count: 40 }, scaledConfig, 1000);
    expect(first.state.deg_score).toBe(70);
    expect(first.state.like_progress).toBe(40);
    expect(first.changes).toContain('like_progress');

    const second = routeEventForMode('blur', first.state, { type: 'like', count: 60 }, scaledConfig, 2000);
    expect(second.state.deg_score).toBe(60);
    expect(second.state.like_progress).toBe(0);
    expect(second.changes).toContain('like_delta');
  });

  it('accumulates follow counts until the configured blur scale is reached', () => {
    const scaledConfig = { ...config, followsPerStep: 3 };
    const first = routeEventForMode('blur', createInitialState(1000), { type: 'follow' }, scaledConfig, 1000);
    expect(first.state.deg_score).toBe(70);
    expect(first.state.follow_progress).toBe(1);
    expect(first.changes).toContain('follow_progress');

    const second = routeEventForMode('blur', first.state, { type: 'follow', count: 2 }, scaledConfig, 2000);
    expect(second.state.deg_score).toBe(75);
    expect(second.state.follow_progress).toBe(0);
    expect(second.changes).toContain('follow_delta');
  });

  it('starts stream at a configurable wow-factor score', () => {
    const state = createInitialState(1000, { ...config, initialScore: 65 });
    expect(state.deg_score).toBe(65);
    expect(mapScoreToStage(state.deg_score, config)).toBe(65);
  });

  it('documents TikFinity setup as five or fewer permanent actions', () => {
    const doc = readFileSync(new URL('../../docs/TIKFINITY_EVENT_ROUTER.md', import.meta.url), 'utf8');
    expect(doc).toContain('5 or fewer');
    expect(doc).toContain('Follow Forwarder');
    expect(doc).toContain('Gift Forwarder');
  });
});
