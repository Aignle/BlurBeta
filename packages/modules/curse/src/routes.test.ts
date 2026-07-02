import { afterEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { CommandRegistry, EventBus, getLogger, type DiscordClient, type ModuleContext } from '@sie/core';
import {
  BetterSqliteClient,
  SqliteRuntimeStateStore,
  SqliteSettingsStore,
  applyMigrations,
  getCoreMigrations,
} from '@sie/db';
import type { EffectDispatchOptions, EffectDispatcher } from '@sie/core';
import type { EffectExecutionResult, EffectIntent } from '@sie/shared';
import { registerRoutes } from './routes.js';
import { CurseService } from './service.js';
import type { CurseModuleConfig } from './types.js';

class RecordingEffectDispatcher implements EffectDispatcher {
  readonly calls: Array<{ intent: EffectIntent; opts: EffectDispatchOptions }> = [];

  async dispatch(intent: EffectIntent, opts: EffectDispatchOptions): Promise<EffectExecutionResult> {
    this.calls.push({ intent, opts });
    return {
      effectId: `effect-${this.calls.length}`,
      status: 'completed',
      connectorId: intent.target,
    };
  }
}

describe('curse routes', () => {
  const dbs: BetterSqliteClient[] = [];

  afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
  });

  it('POST /api/curse/test/apply uses module logic and returns applied state', async () => {
    const fixture = createRouteFixture(dbs);
    const app = Fastify({ logger: false });
    registerRoutes(fixture.ctx, app, fixture.service);

    const res = await app.inject({
      method: 'POST',
      url: '/api/curse/test/apply',
      payload: {
        curseType: 'galaxy_clarity',
        correlationId: 'route-corr-1',
        viewer: {
          platform: 'manual',
          platformUserId: 'manual-route-1',
          displayName: 'Route Viewer',
        },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().result.status).toBe('applied');
    expect(fixture.effects.calls.map((call) => call.intent.kind)).toEqual([
      'overlay.curse.show',
    ]);

    await app.close();
  });

  it('POST /api/curse/clear emits cleanup effects and GET /api/curse/state returns current state', async () => {
    const fixture = createRouteFixture(dbs);
    const app = Fastify({ logger: false });
    registerRoutes(fixture.ctx, app, fixture.service);

    await app.inject({
      method: 'POST',
      url: '/api/curse/test/apply',
      payload: {
        curseType: 'galaxy_clarity',
        viewer: {
          platform: 'manual',
          platformUserId: 'manual-route-2',
          displayName: 'Clear Route Viewer',
        },
      },
    });

    const stateBefore = await app.inject({
      method: 'GET',
      url: '/api/curse/state',
    });
    expect(stateBefore.statusCode).toBe(200);
    expect(stateBefore.json().activeCurses).toHaveLength(1);

    const cleared = await app.inject({
      method: 'POST',
      url: '/api/curse/clear',
      payload: {
        correlationId: 'route-clear-corr',
      },
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().result.cleared).toBe(1);

    const stateAfter = await app.inject({
      method: 'GET',
      url: '/api/curse/state',
    });
    expect(stateAfter.json().activeCurses).toHaveLength(0);
    expect(fixture.effects.calls.map((call) => call.intent.kind)).toEqual([
      'overlay.curse.show',
      'overlay.clear',
    ]);

    await app.close();
  });
});

function createRouteFixture(dbs: BetterSqliteClient[]): {
  ctx: ModuleContext;
  effects: RecordingEffectDispatcher;
  service: CurseService;
} {
  const db = new BetterSqliteClient(':memory:');
  dbs.push(db);
  applyMigrations(db, getCoreMigrations(), getLogger());
  const runtime = new SqliteRuntimeStateStore(db);
  const settings = new SqliteSettingsStore(db);
  const effects = new RecordingEffectDispatcher();
  const ctx: ModuleContext = {
    logger: getLogger(),
    db,
    discord: noOpDiscord(),
    settings,
    commands: new CommandRegistry(getLogger()),
    events: new EventBus(),
    effects,
    runtime,
    currentSessionId: () => 12,
  };
  const config: CurseModuleConfig = {
    enabled: true,
    globalCooldownMs: 0,
    viewerCooldownMs: 0,
    typeCooldownMs: 0,
    galaxyDurationMs: 30000,
    likesPerClarityPoint: 500,
    followScoreDelta: 1,
    messageKeyword: '',
    allowLiveTikTokInput: false,
    outputs: {
      overlayEnabled: true,
      obsEnabled: false,
      obsSourceName: '',
      obsFilterName: '',
      serialEnabled: false,
      serialCommand: 'spray',
      serialDurationMs: 250,
      audioEnabled: false,
      audioFile: '',
    },
  };
  return {
    ctx,
    effects,
    service: new CurseService(ctx, config),
  };
}

function noOpDiscord(): DiscordClient {
  return {
    async postWebhook(): Promise<void> {},
  };
}
