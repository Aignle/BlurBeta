import { afterEach, describe, expect, it } from 'vitest';
import { CommandRegistry, EventBus, getLogger, type ModuleContext } from '@sie/core';
import {
  BetterSqliteClient,
  SqliteRuntimeStateStore,
  SqliteSettingsStore,
  applyMigrations,
  getCoreMigrations,
} from '@sie/db';
import { emitEngineEvent } from '@sie/core';
import { ENGINE_EVENT_SECRET_HEADER, createEngineEvent, eventSource } from '@sie/shared';
import { buildServer } from './server.js';
import { TikTokInputConnector } from './connectors/tiktok/index.js';

describe('engine callback event route', () => {
  const dbs: BetterSqliteClient[] = [];

  afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
  });

  it('records playback.completed once and suppresses duplicate callback envelopes', async () => {
    const db = new BetterSqliteClient(':memory:');
    dbs.push(db);
    applyMigrations(db, getCoreMigrations(), getLogger());
    seedUser(db, 21, 'callback-user');
    const runtime = new SqliteRuntimeStateStore(db);
    const tiktok = createTikTokConnector(db, runtime);
    await tiktok.start();
    const app = await buildServer({
      ctx: createContext(db, runtime),
      session: {
        current: () => null,
        start: () => ({ id: 1 }),
        end: () => null,
      } as any,
      logger: getLogger(),
      agentEventSecret: 'callback-secret',
      agentStatus: async () => null,
      connectorHealth: () => [],
      runtimeStore: runtime,
      tiktok,
      curseState: () => null,
      panicReset: async () => emptyPanicReset(),
      preflight: async () => ({
        ranAt: new Date().toISOString(),
        checks: [],
        capabilities: [],
        summary: { pass: 0, warn: 0, fail: 0 },
      }),
    });

    const event = createEngineEvent({
      type: 'playback.completed',
      source: eventSource('agent', 'agent-audio'),
      correlationId: 'corr-completed',
      causationId: 'effect-completed',
      moduleId: 'walkon',
      connectorId: 'agent-audio',
      payload: {
        playbackId: 'play-1',
        filename: 'theme.mp3',
        completedAt: 789,
        actorUserId: 21,
        sessionId: 8,
      },
    });

    const first = await app.inject({
      method: 'POST',
      url: '/api/agent/events',
      headers: {
        'content-type': 'application/json',
        [ENGINE_EVENT_SECRET_HEADER]: 'callback-secret',
      },
      payload: event,
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ ok: true });

    const second = await app.inject({
      method: 'POST',
      url: '/api/agent/events',
      headers: {
        'content-type': 'application/json',
        [ENGINE_EVENT_SECRET_HEADER]: 'callback-secret',
      },
      payload: event,
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ ok: true, duplicate: true });

    const rows = db
      .prepare<[], { event: string; data_json: string | null }>(
        "SELECT event, data_json FROM event_logs WHERE event = 'playback.completed' ORDER BY id ASC"
      )
      .all();
    expect(rows).toHaveLength(1);
    const envelope = JSON.parse(rows[0]!.data_json ?? '{}');
    expect(envelope.id).toBe(event.id);
    expect(envelope.correlationId).toBe('corr-completed');
    expect(envelope.causationId).toBe('effect-completed');
    expect(envelope.moduleId).toBe('walkon');
    expect(envelope.connectorId).toBe('agent-audio');
    expect(envelope.payload.sessionId).toBe(8);
    expect(runtime.hasIdempotencyKey(`engine-event:${event.id}`)).toBe(true);

    await app.close();
    await tiktok.stop();
  });

  it('rejects malformed legacy playback.completed callbacks without logging them', async () => {
    const db = new BetterSqliteClient(':memory:');
    dbs.push(db);
    applyMigrations(db, getCoreMigrations(), getLogger());
    const runtime = new SqliteRuntimeStateStore(db);
    const tiktok = createTikTokConnector(db, runtime);
    await tiktok.start();
    const app = await buildServer({
      ctx: createContext(db, runtime),
      session: {
        current: () => null,
        start: () => ({ id: 1 }),
        end: () => null,
      } as any,
      logger: getLogger(),
      agentEventSecret: 'callback-secret',
      agentStatus: async () => null,
      connectorHealth: () => [],
      runtimeStore: runtime,
      tiktok,
      curseState: () => null,
      panicReset: async () => emptyPanicReset(),
      preflight: async () => ({
        ranAt: new Date().toISOString(),
        checks: [],
        capabilities: [],
        summary: { pass: 0, warn: 0, fail: 0 },
      }),
    });

    const event = createEngineEvent({
      type: 'playback.completed',
      source: eventSource('agent', 'agent-audio'),
      correlationId: 'corr-legacy-completed',
      moduleId: 'walkon',
      connectorId: 'agent-audio',
      payload: {
        completedAt: 789,
      },
    });

    const response = await app.inject({
      method: 'POST',
      url: '/api/agent/events',
      headers: {
        'content-type': 'application/json',
        [ENGINE_EVENT_SECRET_HEADER]: 'callback-secret',
      },
      payload: event,
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      ok: false,
      code: 'bad_request',
    });

    const rows = db
      .prepare<[], { event: string }>(
        "SELECT event FROM event_logs WHERE event = 'playback.completed'"
      )
      .all();
    expect(rows).toHaveLength(0);

    await app.close();
    await tiktok.stop();
  });
});

describe('manual intake routes', () => {
  const dbs: BetterSqliteClient[] = [];

  afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
  });

  it('emits normalized manual gift events and suppresses duplicate upstream IDs', async () => {
    const db = new BetterSqliteClient(':memory:');
    dbs.push(db);
    applyMigrations(db, getCoreMigrations(), getLogger());
    const runtime = new SqliteRuntimeStateStore(db);
    const tiktok = createTikTokConnector(db, runtime);
    await tiktok.start();
    const app = await buildServer({
      ctx: createContext(db, runtime),
      session: {
        current: () => null,
        start: () => ({ id: 1 }),
        end: () => null,
      } as any,
      logger: getLogger(),
      agentEventSecret: 'callback-secret',
      agentStatus: async () => null,
      connectorHealth: () => [tiktok.getHealth()],
      runtimeStore: runtime,
      tiktok,
      curseState: () => null,
      panicReset: async () => emptyPanicReset(),
      preflight: async () => ({
        ranAt: new Date().toISOString(),
        checks: [],
        capabilities: [],
        summary: { pass: 0, warn: 0, fail: 0 },
      }),
    });

    const payload = {
      upstreamEventId: 'manual-gift-1',
      correlationId: 'manual-gift-corr',
      causationId: 'manual-gift-cause',
      viewer: {
        platformUserId: 'manual-user-1',
        displayName: 'Manual Viewer',
        username: 'manualviewer',
      },
      gift: {
        name: 'Galaxy',
        count: 1,
      },
    };

    const first = await app.inject({
      method: 'POST',
      url: '/api/test/intake/gift',
      payload,
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/test/intake/gift',
      payload,
    });

    expect(first.statusCode).toBe(200);
    expect(first.json().result.emitted).toBe(true);
    expect(second.statusCode).toBe(200);
    expect(second.json().result.duplicate).toBe(true);

    const rows = db
      .prepare<[], { event: string; data_json: string | null }>(
        "SELECT event, data_json FROM event_logs WHERE event LIKE 'intake.%' ORDER BY id ASC"
      )
      .all();
    const normalized = rows
      .filter((row) => row.event === 'intake.viewer.gift')
      .map((row) => JSON.parse(row.data_json ?? '{}'));
    expect(normalized).toHaveLength(1);
    expect(normalized[0]?.correlationId).toBe('manual-gift-corr');
    expect(normalized[0]?.causationId).toBe('manual-gift-cause');
    expect(normalized[0]?.connectorId).toBe('tiktok');

    await app.close();
    await tiktok.stop();
  });

  it('emits normalized manual message events and returns clean errors for malformed payloads', async () => {
    const db = new BetterSqliteClient(':memory:');
    dbs.push(db);
    applyMigrations(db, getCoreMigrations(), getLogger());
    const runtime = new SqliteRuntimeStateStore(db);
    const tiktok = createTikTokConnector(db, runtime);
    await tiktok.start();
    const app = await buildServer({
      ctx: createContext(db, runtime),
      session: {
        current: () => null,
        start: () => ({ id: 1 }),
        end: () => null,
      } as any,
      logger: getLogger(),
      agentEventSecret: 'callback-secret',
      agentStatus: async () => null,
      connectorHealth: () => [tiktok.getHealth()],
      runtimeStore: runtime,
      tiktok,
      curseState: () => null,
      panicReset: async () => emptyPanicReset(),
      preflight: async () => ({
        ranAt: new Date().toISOString(),
        checks: [],
        capabilities: [],
        summary: { pass: 0, warn: 0, fail: 0 },
      }),
    });

    const good = await app.inject({
      method: 'POST',
      url: '/api/test/intake/message',
      payload: {
        viewer: {
          platformUserId: 'manual-user-2',
          displayName: 'Manual Commenter',
          username: 'manualcommenter',
        },
        message: {
          text: 'hello from manual route',
        },
      },
    });
    const bad = await app.inject({
      method: 'POST',
      url: '/api/test/intake/message',
      payload: {
        viewer: {
          platformUserId: 'manual-user-2',
        },
        message: {},
      },
    });

    expect(good.statusCode).toBe(200);
    expect(good.json().result.emitted).toBe(true);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('bad_request');

    const rows = db
      .prepare<[], { event: string }>(
        "SELECT event FROM event_logs WHERE event = 'intake.viewer.message'"
      )
      .all();
    expect(rows).toHaveLength(1);

    await app.close();
    await tiktok.stop();
  });
});

function createContext(
  db: BetterSqliteClient,
  runtime: SqliteRuntimeStateStore
): ModuleContext {
  return {
    logger: getLogger(),
    db,
    discord: {
      async postWebhook(): Promise<void> {},
    },
    settings: new SqliteSettingsStore(db),
    commands: new CommandRegistry(getLogger()),
    events: new EventBus(),
    effects: {
      async dispatch() {
        return {
          effectId: 'noop',
          status: 'skipped' as const,
          connectorId: 'noop',
          message: 'not used in this test',
        };
      },
    },
    runtime,
    currentSessionId: () => null,
  };
}

function seedUser(db: BetterSqliteClient, id: number, login: string): void {
  db.prepare<[number, string]>(
    'INSERT INTO users (id, twitch_login, is_subscriber) VALUES (?, ?, 1)'
  ).run(id, login);
}

function createTikTokConnector(
  db: BetterSqliteClient,
  runtime: SqliteRuntimeStateStore
): TikTokInputConnector {
  return new TikTokInputConnector(
    {
      enabled: true,
      mode: 'manual',
      username: '',
      reconnectBaseDelayMs: 50,
      reconnectMaxDelayMs: 250,
      liveConnectTimeoutMs: 500,
      eventIdTtlMs: 600_000,
      rawEventLogging: false,
    },
    undefined,
    {
      logger: getLogger(),
      runtime,
      emitEvent: (event) => emitEngineEvent(db, event),
    }
  );
}

function emptyPanicReset() {
  return {
    correlationId: 'panic-reset-test',
    expiredActiveCurses: 0,
    resetTargets: [],
    resetResults: [],
    failures: [],
  };
}
