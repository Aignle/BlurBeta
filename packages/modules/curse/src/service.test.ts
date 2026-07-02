import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CommandRegistry,
  EventBus,
  getLogger,
  type DiscordClient,
  type EffectDispatchOptions,
  type EffectDispatcher,
  type ModuleContext,
} from '@sie/core';
import {
  BetterSqliteClient,
  SqliteRuntimeStateStore,
  SqliteSettingsStore,
  applyMigrations,
  getCoreMigrations,
} from '@sie/db';
import {
  createEngineEvent,
  eventSource,
  type EffectExecutionResult,
  type EffectIntent,
  type EngineEventSource,
  type IntakeViewerFollowEvent,
  type IntakeViewerGiftEvent,
  type IntakeViewerLikeEvent,
  type IntakeViewerMessageEvent,
  type ViewerIdentity,
} from '@sie/shared';
import { CurseService } from './service.js';
import { saveLiveTikTokGateState } from './persistence.js';
import type { CurseModuleConfig } from './types.js';

interface RecordedDispatch {
  intent: EffectIntent;
  opts: EffectDispatchOptions;
}

class RecordingEffectDispatcher implements EffectDispatcher {
  readonly calls: RecordedDispatch[] = [];

  constructor(
    private readonly responder: (
      intent: EffectIntent,
      opts: EffectDispatchOptions
    ) => Promise<EffectExecutionResult> = async (intent) => ({
      effectId: `effect-${this.calls.length + 1}`,
      status: 'completed',
      connectorId: connectorIdForTarget(intent.target),
    })
  ) {}

  async dispatch(intent: EffectIntent, opts: EffectDispatchOptions): Promise<EffectExecutionResult> {
    this.calls.push({ intent, opts });
    return this.responder(intent, opts);
  }
}

describe('CurseService MVP rules', () => {
  const dbs: BetterSqliteClient[] = [];

  afterEach(() => {
    vi.useRealTimers();
    for (const db of dbs.splice(0)) db.close();
  });

  it('Galaxy gift applies a curse, emits curse.applied, and routes overlay output', async () => {
    const fixture = createFixture(dbs);

    const event = giftEvent({
      id: 'gift-1',
      correlationId: 'corr-galaxy-1',
      causationId: 'upstream-1',
      viewer: viewer('viewer-1', 'Galaxy User'),
      gift: { name: 'Galaxy', count: 1, value: 1000 },
    });

    await fixture.service.onGift(event);

    expect(fixture.effects.calls.map((call) => call.intent.kind)).toEqual([
      'overlay.curse.show',
    ]);
    expect(fixture.runtime.listActiveCurses()).toHaveLength(1);

    const events = curseEvents(fixture.db);
    expect(events.map((eventRow) => eventRow.event)).toContain('curse.applied');
    const applied = events.find((eventRow) => eventRow.event === 'curse.applied')?.envelope;
    expect(applied?.correlationId).toBe('corr-galaxy-1');
    expect(applied?.causationId).toEqual(expect.any(String));
    expect(applied?.moduleId).toBe('curse');
    expect(applied?.payload.sourceEventId).toBe('gift-1');
  });

  it('emits optional OBS, serial, and audio effects only when configured', async () => {
    const fixture = createFixture(dbs, {
      config: withConfig({
        outputs: {
          overlayEnabled: true,
          obsEnabled: true,
          obsSourceName: 'Gameplay',
          obsFilterName: 'Clarity',
          serialEnabled: true,
          serialCommand: 'spray',
          serialDurationMs: 250,
          audioEnabled: true,
          audioFile: 'galaxy.mp3',
        },
      }),
    });

    await fixture.service.onGift(
      giftEvent({
        id: 'gift-2',
        correlationId: 'corr-galaxy-2',
        viewer: viewer('viewer-2', 'Full Output User'),
        gift: { name: 'Galaxy', count: 1 },
      })
    );

    expect(fixture.effects.calls.map((call) => call.intent.kind)).toEqual([
      'overlay.curse.show',
      'obs.sourceFilter.setEnabled',
      'serial.command',
      'audio.play',
    ]);
  });

  it('rejects repeated curse triggers on global cooldown', async () => {
    const fixture = createFixture(dbs, {
      config: withConfig({
        globalCooldownMs: 60000,
        viewerCooldownMs: 0,
        typeCooldownMs: 0,
      }),
    });

    await fixture.service.onGift(
      giftEvent({
        id: 'gift-global-1',
        correlationId: 'corr-global-1',
        viewer: viewer('viewer-1', 'First Viewer'),
        gift: { name: 'Galaxy', count: 1 },
      })
    );
    await fixture.service.onGift(
      giftEvent({
        id: 'gift-global-2',
        correlationId: 'corr-global-2',
        viewer: viewer('viewer-2', 'Second Viewer'),
        gift: { name: 'Galaxy', count: 1 },
      })
    );

    expect(eventsByName(fixture.db, 'curse.rejected')).toHaveLength(1);
    expect(eventsByName(fixture.db, 'curse.rejected')[0]?.payload.reason).toBe('cooldown');
  });

  it('rejects repeated curse triggers on viewer cooldown', async () => {
    const fixture = createFixture(dbs, {
      config: withConfig({
        globalCooldownMs: 0,
        viewerCooldownMs: 60000,
        typeCooldownMs: 0,
      }),
    });

    await fixture.service.onGift(
      giftEvent({
        id: 'gift-viewer-1',
        correlationId: 'corr-viewer-1',
        viewer: viewer('viewer-repeat', 'Repeat Viewer'),
        gift: { name: 'Galaxy', count: 1 },
      })
    );
    await fixture.service.onGift(
      giftEvent({
        id: 'gift-viewer-2',
        correlationId: 'corr-viewer-2',
        viewer: viewer('viewer-repeat', 'Repeat Viewer'),
        gift: { name: 'Galaxy', count: 1 },
      })
    );

    expect(eventsByName(fixture.db, 'curse.rejected')).toHaveLength(1);
    expect(fixture.runtime.getCooldown('curse:viewer:manual:viewer-repeat')).not.toBeNull();
  });

  it('rejects repeated curse triggers on curse-type cooldown', async () => {
    const fixture = createFixture(dbs, {
      config: withConfig({
        globalCooldownMs: 0,
        viewerCooldownMs: 0,
        typeCooldownMs: 60000,
      }),
    });

    await fixture.service.onGift(
      giftEvent({
        id: 'gift-type-1',
        correlationId: 'corr-type-1',
        viewer: viewer('viewer-a', 'Viewer A'),
        gift: { name: 'Galaxy', count: 1 },
      })
    );
    await fixture.service.onGift(
      giftEvent({
        id: 'gift-type-2',
        correlationId: 'corr-type-2',
        viewer: viewer('viewer-b', 'Viewer B'),
        gift: { name: 'Galaxy', count: 1 },
      })
    );

    expect(eventsByName(fixture.db, 'curse.rejected')).toHaveLength(1);
    expect(fixture.runtime.getCooldown('curse:type:galaxy_clarity')).not.toBeNull();
  });

  it('likes spend clarity after the configured threshold', async () => {
    const fixture = createFixture(dbs, {
      config: withConfig({
        likesPerClarityPoint: 500,
      }),
    });

    await fixture.service.adjustClarity(3, 'seed score');
    await fixture.service.onLike(
      likeEvent({
        id: 'like-1',
        correlationId: 'corr-like-1',
        viewer: viewer('viewer-like', 'Like Viewer'),
        like: { count: 600, totalCount: 600 },
      })
    );

    expect(fixture.service.getState().clarity.score).toBe(2);
    expect(fixture.service.getState().likeAccumulator).toBe(100);
    expect(eventsByName(fixture.db, 'clarity.spend.requested')).toHaveLength(1);
    expect(eventsByName(fixture.db, 'clarity.spend.applied')).toHaveLength(1);
    expect(eventsByName(fixture.db, 'clarity.changed')).toHaveLength(2);
  });

  it('follows increase clarity score', async () => {
    const fixture = createFixture(dbs, {
      config: withConfig({
        followScoreDelta: 2,
      }),
    });

    await fixture.service.onFollow(
      followEvent({
        id: 'follow-1',
        correlationId: 'corr-follow-1',
        viewer: viewer('viewer-follow', 'Follow Viewer'),
        follow: { count: 2 },
      })
    );

    expect(fixture.service.getState().clarity.score).toBe(4);
    const changed = eventsByName(fixture.db, 'clarity.changed');
    expect(changed).toHaveLength(1);
    expect(changed[0]?.payload.delta).toBe(4);
  });

  it('messages do not trigger a curse by default', async () => {
    const fixture = createFixture(dbs);

    await fixture.service.onMessage(
      messageEvent({
        id: 'message-1',
        correlationId: 'corr-message-1',
        viewer: viewer('viewer-message', 'Message Viewer'),
        message: { text: '!curse' },
      })
    );

    expect(fixture.effects.calls).toHaveLength(0);
    expect(eventsByName(fixture.db, 'curse.applied')).toHaveLength(0);
  });

  it('expiration emits curse.expired and cleanup effects', async () => {
    vi.useFakeTimers();
    const fixture = createFixture(dbs, {
      config: withConfig({
        galaxyDurationMs: 1000,
      }),
    });

    await fixture.service.onGift(
      giftEvent({
        id: 'gift-expire-1',
        correlationId: 'corr-expire-1',
        viewer: viewer('viewer-expire', 'Expire Viewer'),
        gift: { name: 'Galaxy', count: 1 },
      })
    );
    await vi.advanceTimersByTimeAsync(1100);

    expect(eventsByName(fixture.db, 'curse.expired')).toHaveLength(1);
    expect(fixture.effects.calls.map((call) => call.intent.kind)).toEqual([
      'overlay.curse.show',
      'overlay.clear',
    ]);
  });

  it('operator clear emits cleanup effects and clears persisted state', async () => {
    const fixture = createFixture(dbs);

    await fixture.service.onGift(
      giftEvent({
        id: 'gift-clear-1',
        correlationId: 'corr-clear-1',
        viewer: viewer('viewer-clear', 'Clear Viewer'),
        gift: { name: 'Galaxy', count: 1 },
      })
    );
    const result = await fixture.service.clearActiveCurses({
      correlationId: 'corr-clear-op',
      source: eventSource('operator', 'test.clear'),
    });

    expect(result.cleared).toBe(1);
    expect(fixture.runtime.listActiveCurses()).toHaveLength(0);
    expect(fixture.effects.calls.map((call) => call.intent.kind)).toEqual([
      'overlay.curse.show',
      'overlay.clear',
    ]);
    expect(eventsByName(fixture.db, 'curse.cleared')).toHaveLength(1);
  });

  it('effect failures do not crash the module or roll back curse state', async () => {
    const fixture = createFixture(dbs, {
      effectsResponder: async (intent) => ({
        effectId: `failed-${intent.kind}`,
        status: 'failed',
        connectorId: connectorIdForTarget(intent.target),
        message: 'synthetic failure',
      }),
    });

    await fixture.service.onGift(
      giftEvent({
        id: 'gift-failed-effect',
        correlationId: 'corr-failed-effect',
        viewer: viewer('viewer-fail', 'Failure Viewer'),
        gift: { name: 'Galaxy', count: 1 },
      })
    );

    expect(fixture.runtime.listActiveCurses()).toHaveLength(1);
    expect(eventsByName(fixture.db, 'curse.applied')).toHaveLength(1);
  });

  it('observe-only live TikTok gifts are logged as ignored and do not emit effects', async () => {
    const fixture = createFixture(dbs, {
      config: withConfig({
        allowLiveTikTokInput: false,
      }),
    });

    await fixture.service.onGift(
      giftEvent({
        id: 'gift-live-ignored-1',
        correlationId: 'corr-live-ignored-1',
        viewer: viewer('tiktok-live-1', 'Live Viewer'),
        gift: { name: 'Galaxy', count: 1 },
        source: eventSource('tiktok', 'streamer'),
        platform: 'tiktok',
      })
    );

    expect(fixture.effects.calls).toHaveLength(0);
    expect(eventsByName(fixture.db, 'curse.applied')).toHaveLength(0);
    expect(eventsByName(fixture.db, 'intake.ignored')).toHaveLength(1);
    expect(eventsByName(fixture.db, 'intake.ignored')[0]?.payload.reason).toBe(
      'live_tiktok_config_disabled'
    );
  });

  it('fixture intake can still trigger curse rules while live TikTok is observe-only', async () => {
    const fixture = createFixture(dbs, {
      config: withConfig({
        allowLiveTikTokInput: false,
      }),
    });

    await fixture.service.onGift(
      giftEvent({
        id: 'gift-fixture-1',
        correlationId: 'corr-fixture-1',
        viewer: viewer('fixture-1', 'Fixture Viewer'),
        gift: { name: 'Galaxy', count: 1 },
        source: eventSource('system', 'tiktok.fixture'),
        platform: 'fixture',
      })
    );

    expect(fixture.effects.calls.map((call) => call.intent.kind)).toEqual([
      'overlay.curse.show',
    ]);
    expect(eventsByName(fixture.db, 'curse.applied')).toHaveLength(1);
  });

  it('armed live TikTok gifts reach curse logic through the normalized event contract', async () => {
    const fixture = createFixture(dbs, {
      config: withConfig({
        allowLiveTikTokInput: true,
      }),
    });
    saveLiveTikTokGateState(fixture.ctx.settings, {
      armed: true,
      updatedAt: new Date().toISOString(),
      armedAt: new Date().toISOString(),
      disarmedAt: null,
      lastChangedBy: 'test',
      reason: 'test_arm',
    });

    await fixture.service.onGift(
      giftEvent({
        id: 'gift-live-armed-1',
        correlationId: 'corr-live-armed-1',
        viewer: viewer('tiktok-live-2', 'Live Armed Viewer'),
        gift: { name: 'Galaxy', count: 1 },
        source: eventSource('tiktok', 'streamer'),
        platform: 'tiktok',
      })
    );

    expect(fixture.effects.calls.map((call) => call.intent.kind)).toEqual([
      'overlay.curse.show',
    ]);
    expect(eventsByName(fixture.db, 'curse.applied')).toHaveLength(1);
    expect(eventsByName(fixture.db, 'intake.ignored')).toHaveLength(0);
  });

  it('disarming after a live trigger prevents future live TikTok curse effects', async () => {
    const fixture = createFixture(dbs, {
      config: withConfig({
        allowLiveTikTokInput: true,
      }),
    });
    saveLiveTikTokGateState(fixture.ctx.settings, {
      armed: true,
      updatedAt: new Date().toISOString(),
      armedAt: new Date().toISOString(),
      disarmedAt: null,
      lastChangedBy: 'test',
      reason: 'test_arm',
    });

    await fixture.service.onGift(
      giftEvent({
        id: 'gift-live-armed-2',
        correlationId: 'corr-live-armed-2',
        viewer: viewer('tiktok-live-3', 'Live Armed Viewer Two'),
        gift: { name: 'Galaxy', count: 1 },
        source: eventSource('tiktok', 'streamer'),
        platform: 'tiktok',
      })
    );
    saveLiveTikTokGateState(fixture.ctx.settings, {
      armed: false,
      updatedAt: new Date().toISOString(),
      armedAt: null,
      disarmedAt: new Date().toISOString(),
      lastChangedBy: 'test',
      reason: 'test_disarm',
    });

    await fixture.service.clearActiveCurses({
      correlationId: 'corr-live-disarm-clear',
      source: eventSource('operator', 'test.clear'),
    });
    fixture.effects.calls.length = 0;

    await fixture.service.onGift(
      giftEvent({
        id: 'gift-live-disarmed-2',
        correlationId: 'corr-live-disarmed-2',
        viewer: viewer('tiktok-live-4', 'Live Disarmed Viewer'),
        gift: { name: 'Galaxy', count: 1 },
        source: eventSource('tiktok', 'streamer'),
        platform: 'tiktok',
      })
    );

    expect(fixture.effects.calls).toHaveLength(0);
    expect(eventsByName(fixture.db, 'intake.ignored').at(-1)?.payload.reason).toBe(
      'live_tiktok_disarmed'
    );
  });

});

function createFixture(
  dbs: BetterSqliteClient[],
  opts?: {
    config?: CurseModuleConfig;
    effectsResponder?: (
      intent: EffectIntent,
      opts: EffectDispatchOptions
    ) => Promise<EffectExecutionResult>;
  }
): {
  db: BetterSqliteClient;
  ctx: ModuleContext;
  runtime: SqliteRuntimeStateStore;
  effects: RecordingEffectDispatcher;
  service: CurseService;
  config: CurseModuleConfig;
} {
  const db = new BetterSqliteClient(':memory:');
  dbs.push(db);
  applyMigrations(db, getCoreMigrations(), getLogger());
  const runtime = new SqliteRuntimeStateStore(db);
  db.prepare<[number, string]>(
    'INSERT INTO users (id, twitch_login, is_subscriber) VALUES (?, ?, 1)'
  ).run(42, 'test-actor');
  const settings = new SqliteSettingsStore(db);
  const effects = new RecordingEffectDispatcher(opts?.effectsResponder);
  const ctx: ModuleContext = {
    logger: getLogger(),
    db,
    discord: noOpDiscord(),
    settings,
    commands: new CommandRegistry(getLogger()),
    events: new EventBus(),
    effects,
    runtime,
    currentSessionId: () => 9,
  };
  const config = opts?.config ?? withConfig();
  const service = new CurseService(ctx, config);
  return {
    db,
    ctx,
    runtime,
    effects,
    service,
    config,
  };
}

function withConfig(overrides?: Partial<CurseModuleConfig> & {
  outputs?: Partial<CurseModuleConfig['outputs']>;
}): CurseModuleConfig {
  return {
    enabled: true,
    globalCooldownMs: 10000,
    viewerCooldownMs: 30000,
    typeCooldownMs: 15000,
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
      ...(overrides?.outputs ?? {}),
    },
    ...(overrides ?? {}),
  };
}

function giftEvent(input: {
  id: string;
  correlationId: string;
  causationId?: string;
  viewer: ViewerIdentity;
  gift: {
    name: string;
    count: number;
    value?: number;
    repeatId?: string;
    streakId?: string;
    isStreakFinal?: boolean;
  };
  source?: EngineEventSource;
  platform?: 'manual' | 'fixture' | 'tiktok' | 'twitch';
}): IntakeViewerGiftEvent {
  return createEngineEvent({
    id: input.id,
    type: 'intake.viewer.gift',
    source: input.source ?? eventSource('operator', 'test.intake.gift'),
    correlationId: input.correlationId,
    ...(input.causationId ? { causationId: input.causationId } : {}),
    connectorId: 'tiktok',
    payload: {
      platform: input.platform ?? 'manual',
      viewer: input.viewer,
      gift: input.gift,
      rawPlatformEventType: 'manual.gift',
      actorUserId: 42,
      sessionId: 9,
    },
  });
}

function likeEvent(input: {
  id: string;
  correlationId: string;
  viewer: ViewerIdentity;
  like: {
    count: number;
    totalCount?: number;
  };
  source?: EngineEventSource;
  platform?: 'manual' | 'fixture' | 'tiktok' | 'twitch';
}): IntakeViewerLikeEvent {
  return createEngineEvent({
    id: input.id,
    type: 'intake.viewer.like',
    source: input.source ?? eventSource('operator', 'test.intake.like'),
    correlationId: input.correlationId,
    connectorId: 'tiktok',
    payload: {
      platform: input.platform ?? 'manual',
      viewer: input.viewer,
      like: input.like,
      rawPlatformEventType: 'manual.like',
      actorUserId: 42,
      sessionId: 9,
    },
  });
}

function followEvent(input: {
  id: string;
  correlationId: string;
  viewer: ViewerIdentity;
  follow: {
    count?: number;
  };
  source?: EngineEventSource;
  platform?: 'manual' | 'fixture' | 'tiktok' | 'twitch';
}): IntakeViewerFollowEvent {
  return createEngineEvent({
    id: input.id,
    type: 'intake.viewer.follow',
    source: input.source ?? eventSource('operator', 'test.intake.follow'),
    correlationId: input.correlationId,
    connectorId: 'tiktok',
    payload: {
      platform: input.platform ?? 'manual',
      viewer: input.viewer,
      follow: input.follow,
      rawPlatformEventType: 'manual.follow',
      actorUserId: 42,
      sessionId: 9,
    },
  });
}

function messageEvent(input: {
  id: string;
  correlationId: string;
  viewer: ViewerIdentity;
  message: {
    text: string;
  };
  source?: EngineEventSource;
  platform?: 'manual' | 'fixture' | 'tiktok' | 'twitch';
}): IntakeViewerMessageEvent {
  return createEngineEvent({
    id: input.id,
    type: 'intake.viewer.message',
    source: input.source ?? eventSource('operator', 'test.intake.message'),
    correlationId: input.correlationId,
    connectorId: 'tiktok',
    payload: {
      platform: input.platform ?? 'manual',
      viewer: input.viewer,
      message: input.message,
      rawPlatformEventType: 'manual.message',
      actorUserId: 42,
      sessionId: 9,
    },
  });
}

function viewer(platformUserId: string, displayName: string): ViewerIdentity {
  return {
    platform: 'manual',
    platformUserId,
    displayName,
    username: displayName.toLowerCase().replace(/\s+/g, ''),
  };
}

function curseEvents(db: BetterSqliteClient): Array<{
  event: string;
  envelope: Record<string, any>;
}> {
  return db
    .prepare<[], { event: string; data_json: string | null }>(
      "SELECT event, data_json FROM event_logs WHERE module = 'curse' ORDER BY id ASC"
    )
    .all()
    .map((row) => ({
      event: row.event,
      envelope: JSON.parse(row.data_json ?? '{}'),
    }));
}

function eventsByName(db: BetterSqliteClient, name: string): Array<Record<string, any>> {
  return curseEvents(db)
    .filter((row) => row.event === name)
    .map((row) => row.envelope);
}

function connectorIdForTarget(target: EffectIntent['target']): string {
  switch (target) {
    case 'overlay':
      return 'overlay-tcp';
    case 'obs':
      return 'obs';
    case 'arduino':
      return 'serial';
    case 'agent':
      return 'agent-audio';
  }
}

function noOpDiscord(): DiscordClient {
  return {
    async postWebhook(): Promise<void> {},
  };
}
