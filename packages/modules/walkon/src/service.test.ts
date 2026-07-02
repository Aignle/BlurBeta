import { afterEach, describe, expect, it } from 'vitest';
import {
  CommandRegistry,
  EffectRouter,
  EventBus,
  getLogger,
  type ConnectorHealth,
  type DiscordClient,
  type ModuleContext,
  type OutputConnector,
} from '@sie/core';
import {
  BetterSqliteClient,
  SqliteRuntimeStateStore,
  SqliteSettingsStore,
  applyMigrations,
  getCoreMigrations,
} from '@sie/db';
import {
  type EffectDispatchCommand,
  type EffectExecutionResult,
  type EngineEvent,
} from '@sie/shared';
import { walkonModule } from './index.js';
import { DEFAULT_SETTINGS, WalkonService } from './service.js';

class FakeAgentOutputConnector
  implements OutputConnector<EffectDispatchCommand, EffectExecutionResult>
{
  readonly id = 'agent-audio';
  readonly kind = 'output' as const;
  readonly calls: EffectDispatchCommand[] = [];

  async start(): Promise<void> {}
  async stop(): Promise<void> {}
  getHealth(): ConnectorHealth {
    return {
      connectorId: this.id,
      status: 'healthy',
      since: new Date().toISOString(),
      details: {
        stubbed: false,
        liveReady: true,
      },
    };
  }

  constructor(
    private readonly responder: (
      command: EffectDispatchCommand
    ) => Promise<EffectExecutionResult>
  ) {}

  async execute(command: EffectDispatchCommand): Promise<EffectExecutionResult> {
    this.calls.push(command);
    return this.responder(command);
  }
}

describe('WalkonService effect routing', () => {
  const dbs: BetterSqliteClient[] = [];

  afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
  });

  it('dispatches normal walk-on playback as an audio.play effect through the router', async () => {
    const events: EngineEvent[] = [];
    const connector = new FakeAgentOutputConnector(async (command) => ({
      effectId: command.effectId,
      status: 'started',
      connectorId: 'agent-audio',
      message: 'audio started',
      details: { playbackId: 'play-1' },
    }));
    const { service } = createFixture(dbs, {
      connector,
      events,
      sessionId: 101,
      settings: {
        ...DEFAULT_SETTINGS,
        voteThreshold: 1,
      },
    });

    const nominatorId = service.upsertUser({
      login: 'nominator',
      isSubscriber: true,
    });
    const targetId = service.upsertUser({
      login: 'target',
      isSubscriber: true,
    });
    const voterId = service.upsertUser({
      login: 'voter',
      isSubscriber: true,
    });

    const nomination = service.nominate({
      nominator: { userId: nominatorId, isSubscriber: true },
      targetLogin: 'target',
      songTitle: 'Boss Theme',
      link: 'https://example.com/theme',
      timestampRange: '0:00-0:06',
    });
    service.vote({
      voter: { userId: voterId, isSubscriber: true },
      targetLogin: 'target',
      yes: true,
    });
    service.markReady({
      actorUserId: nominatorId,
      nominationId: nomination.id,
      filename: 'theme.mp3',
    });

    const attempted = await service.playForUserIfEligible(targetId);

    expect(attempted).toBe(true);
    expect(connector.calls).toHaveLength(1);
    expect(connector.calls[0]?.intent).toEqual({
      kind: 'audio.play',
      target: 'agent',
      payload: {
        filename: 'theme.mp3',
        mode: 'normal',
      },
    });
    expect(connector.calls[0]?.moduleId).toBe('walkon');
    expect(connector.calls[0]?.sessionId).toBe(101);

    expect(events.map((event) => event.type)).toEqual([
      'effect.requested',
      'effect.dispatched',
      'effect.completed',
    ]);
    const correlationIds = new Set(events.map((event) => event.correlationId));
    expect(correlationIds.size).toBe(1);
    for (const event of events) {
      expect(event.id).toEqual(expect.any(String));
      expect(event.moduleId).toBe('walkon');
      expect(event.connectorId).toBe('agent-audio');
    }
  });

  it('dispatches testPlay as a strict-preemption audio.play effect in test mode', async () => {
    const connector = new FakeAgentOutputConnector(async (command) => ({
      effectId: command.effectId,
      status: 'started',
      connectorId: 'agent-audio',
      message: 'audio preempt started',
      details: { preemptedPlaybackId: 'current-track' },
    }));
    const { service, db } = createFixture(dbs, {
      connector,
      sessionId: 202,
    });

    const nominatorId = service.upsertUser({
      login: 'nominator',
      isSubscriber: true,
    });
    const targetId = service.upsertUser({
      login: 'target',
      isSubscriber: true,
    });

    const nomination = service.nominate({
      nominator: { userId: nominatorId, isSubscriber: true },
      targetLogin: 'target',
      songTitle: 'Boss Theme',
      link: 'https://example.com/theme',
      timestampRange: '0:00-0:06',
    });
    // The service only needs a ready song for testPlay, so we can mark it ready directly.
    updateNominationStatus(db, nomination.id, 'queued');
    service.markReady({
      actorUserId: nominatorId,
      nominationId: nomination.id,
      filename: 'theme.mp3',
    });

    const result = await service.testPlay(targetId);

    expect(result.ok).toBe(true);
    expect(connector.calls).toHaveLength(1);
    expect(connector.calls[0]?.intent).toEqual({
      kind: 'audio.play',
      target: 'agent',
      payload: {
        filename: 'theme.mp3',
        mode: 'test',
      },
    });
    expect(connector.calls[0]?.moduleId).toBe('walkon');
  });
});

function createFixture(
  dbs: BetterSqliteClient[],
  opts: {
  connector: OutputConnector<EffectDispatchCommand, EffectExecutionResult>;
  events?: EngineEvent[];
  sessionId: number;
  settings?: typeof DEFAULT_SETTINGS;
}): {
  db: BetterSqliteClient;
  service: WalkonService;
} {
  const db = new BetterSqliteClient(':memory:');
  dbs.push(db);
  applyMigrations(db, getCoreMigrations(), getLogger());
  applyMigrations(db, walkonModule.migrations ?? [], getLogger());
  db.prepare<[number, number]>('INSERT INTO stream_sessions (id, started_at) VALUES (?, ?)')
    .run(opts.sessionId, 1);

  const runtime = new SqliteRuntimeStateStore(db);
  const settings = new SqliteSettingsStore(db);
  settings.set('walkon', 'config', opts.settings ?? DEFAULT_SETTINGS);

  const effectRouter = new EffectRouter({
    connectors: { agent: opts.connector },
    emitEvent: (event) => {
      opts.events?.push(event);
    },
    runtime,
    logger: getLogger(),
  });

  const ctx: ModuleContext = {
    logger: getLogger(),
    db,
    discord: noOpDiscord(),
    settings,
    commands: new CommandRegistry(getLogger()),
    events: new EventBus(),
    effects: effectRouter,
    runtime,
    currentSessionId: () => opts.sessionId,
  };

  return {
    db,
    service: new WalkonService(ctx),
  };
}

function noOpDiscord(): DiscordClient {
  return {
    async postWebhook(): Promise<void> {},
  };
}

function updateNominationStatus(db: BetterSqliteClient, nominationId: number, status: 'queued'): void {
  db
    .prepare<[string, number]>(
      'UPDATE walkon_nominations SET status = ?, updated_at = strftime(\'%s\',\'now\') WHERE id = ?'
    )
    .run(status, nominationId);
}
