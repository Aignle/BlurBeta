import { describe, expect, it } from 'vitest';
import {
  formatSimpleLiveTapBetaReadyReport,
  parseArgs,
  runSimpleLiveTapBetaReadyCheck,
} from './CheckSimpleLiveTapBlurFlipBetaReady.mjs';

describe('CheckSimpleLiveTapBlurFlipBetaReady parseArgs', () => {
  it('defaults to read-only local bridge and native overlay port', () => {
    const options = parseArgs({ argv: [], env: {} });
    expect(options).toMatchObject({
      bridgeUrl: 'http://127.0.0.1:45900',
      overlayHost: '127.0.0.1',
      overlayPort: 45888,
      timeoutMs: 1500,
      armedSynthetic: false,
    });
  });

  it('honors explicit operator options', () => {
    const options = parseArgs({
      argv: [
        '--bridge-url', 'http://10.0.0.56:45900/',
        '--overlay-host', '10.0.0.56',
        '--overlay-port', '45889',
        '--timeout-ms', '2500',
        '--token-env', 'CUSTOM_TOKEN',
        '--armed-synthetic',
      ],
      env: {},
    });

    expect(options).toMatchObject({
      bridgeUrl: 'http://10.0.0.56:45900',
      overlayHost: '10.0.0.56',
      overlayPort: 45889,
      timeoutMs: 2500,
      tokenEnv: 'CUSTOM_TOKEN',
      armedSynthetic: true,
    });
  });
});

describe('CheckSimpleLiveTapBlurFlipBetaReady read-only check', () => {
  it('proves the beta posture without POSTing or leaking sensitive fields', async () => {
    const calls = [];
    const result = await runSimpleLiveTapBetaReadyCheck({
      fetchImpl: fakeFetch(calls),
      tcpProbe: async () => ({ host: '127.0.0.1', port: 45888, reachable: true, error: '' }),
      env: {},
    });

    expect(result.ok).toBe(true);
    expect(calls.map((call) => `${call.method} ${call.pathname}`)).toEqual([
      'GET /status',
      'GET /api/simple-livetap-status',
      'GET /perf-watch/state',
    ]);
    expect(result.checks.map((check) => check.name)).toEqual(expect.arrayContaining([
      'bridge_45900_reachable',
      'native_overlay_tcp_45888_reachable',
      'simple_status_endpoint_available',
      'simple_status_sanitized',
      'livetap_source_posture_visible',
      'tikfinity_fallback_off',
      'command_owner_matches_enabled_state',
      'warnings_surfaced',
    ]));

    const report = formatSimpleLiveTapBetaReadyReport(result);
    expect(report).toContain('PASS Simple LiveTap beta readiness passed.');
    expect(report).not.toContain('viewer-name');
    expect(report).not.toContain('raw-secret');
    expect(report).not.toContain('bridge-secret');
  });
});

describe('CheckSimpleLiveTapBlurFlipBetaReady armed synthetic proof', () => {
  it('uses local controls and disables Simple Mode in cleanup', async () => {
    const calls = [];
    const state = {
      enabled: false,
      owner: 'full_blur_brain',
      flips: 0,
      blurs: 0,
      activeBlur: false,
    };

    const result = await runSimpleLiveTapBetaReadyCheck({
      armedSynthetic: true,
      fetchImpl: fakeFetch(calls, state),
      tcpProbe: async () => ({ host: '127.0.0.1', port: 45888, reachable: true, error: '' }),
      env: {},
      timeoutMs: 500,
    });

    expect(result.ok).toBe(true);
    expect(calls.map((call) => `${call.method} ${call.pathname}`)).toEqual([
      'GET /status',
      'GET /api/simple-livetap-status',
      'GET /perf-watch/state',
      'POST /controls/simple-livetap/disable',
      'POST /controls/simple-livetap/enable',
      'POST /controls/simple-livetap/test-like',
      'POST /controls/simple-livetap/test-follow',
      'GET /api/simple-livetap-status',
      'POST /controls/simple-livetap/disable',
    ]);
    expect(result.synthetic).toMatchObject({
      cleanupDisabled: true,
      flipProved: true,
      blurProved: true,
      autoClearProved: true,
    });
    expect(state.enabled).toBe(false);
    expect(state.owner).toBe('full_blur_brain');
  });
});

function fakeFetch(calls, state = null) {
  return async (url, init = {}) => {
    const parsed = new URL(String(url));
    const method = init.method || 'GET';
    calls.push({ method, pathname: parsed.pathname });

    if (method === 'GET' && parsed.pathname === '/status') {
      return jsonResponse({
        ok: true,
        simpleLiveTap: simpleSnapshot(state),
        rawPayload: 'raw-secret',
      });
    }

    if (method === 'GET' && parsed.pathname === '/api/simple-livetap-status') {
      if (state?.activeBlur) state.activeBlur = false;
      return jsonResponse({
        ok: true,
        simpleLiveTap: simpleSnapshot(state),
        source: {
          tiktokSourceMode: 'custom_primary',
          mutationAllowedSource: 'custom_tiktok',
          liveTapProductionActive: true,
          liveTapMode: 'active',
          liveTapEnabled: true,
          tikfinityLegacyFallbackEnabled: false,
        },
      });
    }

    if (method === 'GET' && parsed.pathname === '/perf-watch/state') {
      return jsonResponse({
        ok: true,
        readOnly: true,
        sourceMode: {
          mode: 'custom_primary',
          mutationAllowedSource: 'custom_tiktok',
          warnings: [],
        },
        tiktok: {
          liveTapEnabled: true,
          liveTapMode: 'active',
          tikfinityFallbackEnabled: false,
        },
        warnings: [],
      });
    }

    if (method === 'POST' && parsed.pathname === '/controls/simple-livetap/disable') {
      if (state) {
        state.enabled = false;
        state.owner = 'full_blur_brain';
        state.activeBlur = false;
        state.flips = 0;
        state.blurs = 0;
      }
      return jsonResponse({ ok: true, simpleLiveTap: simpleSnapshot(state) });
    }

    if (method === 'POST' && parsed.pathname === '/controls/simple-livetap/enable') {
      if (state) {
        state.enabled = true;
        state.owner = 'simple_livetap';
      }
      return jsonResponse({ ok: true, simpleLiveTap: simpleSnapshot(state) });
    }

    if (method === 'POST' && parsed.pathname === '/controls/simple-livetap/test-like') {
      if (state) state.flips = 1;
      return jsonResponse({ ok: true, simpleLiveTap: simpleSnapshot(state) });
    }

    if (method === 'POST' && parsed.pathname === '/controls/simple-livetap/test-follow') {
      if (state) {
        state.blurs = 1;
        state.activeBlur = true;
      }
      return jsonResponse({ ok: true, simpleLiveTap: simpleSnapshot(state) });
    }

    return jsonResponse({ ok: false }, 404, 'Not Found');
  };
}

function simpleSnapshot(state = null) {
  const enabled = Boolean(state?.enabled);
  return {
    enabled,
    soleOverlayOwner: enabled,
    commandOwner: enabled ? 'simple_livetap' : 'full_blur_brain',
    cadences: {
      likesPerFlip: 500,
      flipCooldownMs: 8000,
      followsPerBlur: 1,
      blurDurationMs: 5000,
      blurCooldownMs: 0,
      blurStage: 100,
    },
    counts: {
      likesSeen: 0,
      likeProgress: 0,
      flipsFired: state?.flips ?? 0,
      followsSeen: 0,
      followProgress: 0,
      blursFired: state?.blurs ?? 0,
    },
    activeBlur: {
      active: Boolean(state?.activeBlur),
      remainingMs: state?.activeBlur ? 500 : 0,
      stage: state?.activeBlur ? 100 : 0,
      expiresAtMs: 0,
    },
    lastAction: 'standby',
    lastActionAt: '2026-06-26T00:00:00.000Z',
    lastBlockedReason: '',
    updatedAt: '2026-06-26T00:00:00.000Z',
  };
}

function jsonResponse(payload, status = 200, statusText = 'OK') {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    async json() { return payload; },
    async text() { return JSON.stringify(payload); },
  };
}
