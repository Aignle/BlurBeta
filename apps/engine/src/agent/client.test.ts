import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLogger } from '@sie/core';
import { BetterSqliteClient, applyMigrations, getCoreMigrations } from '@sie/db';
import { eventSource } from '@sie/shared';
import { AgentHttpClient } from './client.js';

describe('AgentHttpClient playback telemetry', () => {
  let db: BetterSqliteClient;

  beforeEach(() => {
    db = new BetterSqliteClient(':memory:');
    applyMigrations(db, getCoreMigrations(), getLogger());
    seedUser(db, 7, 'tester7');
    seedUser(db, 42, 'tester42');
    seedUser(db, 99, 'tester99');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    db.close();
  });

  it('preserves the playback queued envelope from /play acknowledgements', async () => {
    stubFetch({
      ok: true,
      data: {
        status: 'queued',
        playbackId: 'play-queued',
        queuedAt: 123,
        queuePosition: 2,
        estimatedStartAfterMs: 3000,
      },
    });
    const client = makeClient(db);

    const result = await client.play('theme.mp3', {
      telemetry: {
        source: eventSource('module', 'walkon.auto'),
        correlationId: 'corr-queued',
        causationId: 'effect-queued',
        moduleId: 'walkon',
        actorUserId: 42,
        sessionId: 77,
      },
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe('queued');

    const [requested, queued] = readEngineEvents(db);
    expect(requested?.type).toBe('playback.requested');
    expect(queued?.type).toBe('playback.queued');
    for (const event of [requested, queued]) {
      expect(event?.id).toEqual(expect.any(String));
      expect(event?.correlationId).toBe('corr-queued');
      expect(event?.causationId).toBe('effect-queued');
      expect(event?.moduleId).toBe('walkon');
      expect(event?.connectorId).toBe('agent-audio');
    }
    expect(requested?.payload.sessionId).toBe(77);
    expect(queued?.payload.sessionId).toBe(77);
    expect(queued?.payload.queuePosition).toBe(2);
  });

  it('preserves the playback started and preempted envelopes from /test', async () => {
    stubFetch({
      ok: true,
      data: {
        status: 'started',
        playbackId: 'play-test',
        startedAt: 456,
        preemptedPlaybackId: 'old-play',
      },
    });
    const client = makeClient(db);

    const result = await client.test('theme.mp3', {
      telemetry: {
        source: eventSource('module', 'walkon.test'),
        correlationId: 'corr-test',
        causationId: 'effect-test',
        moduleId: 'walkon',
        actorUserId: 7,
        sessionId: 11,
      },
    });

    expect(result.ok).toBe(true);

    const events = readEngineEvents(db);
    expect(events.map((event) => event.type)).toEqual([
      'playback.requested',
      'playback.started',
      'playback.preempted',
    ]);
    for (const event of events) {
      expect(event.id).toEqual(expect.any(String));
      expect(event.correlationId).toBe('corr-test');
      expect(event.causationId).toBe('effect-test');
      expect(event.moduleId).toBe('walkon');
      expect(event.connectorId).toBe('agent-audio');
      expect(event.payload.sessionId).toBe(11);
    }
  });

  it('preserves the playback failed envelope from rejected /play acknowledgements', async () => {
    stubFetch({
      ok: true,
      data: {
        status: 'rejected',
        reason: 'unsupported',
      },
    });
    const client = makeClient(db);

    const result = await client.play('theme.mp3', {
      telemetry: {
        source: eventSource('module', 'walkon.auto'),
        correlationId: 'corr-fail',
        causationId: 'effect-fail',
        moduleId: 'walkon',
        actorUserId: 99,
        sessionId: 33,
      },
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('unsupported');

    const events = readEngineEvents(db);
    expect(events.map((event) => event.type)).toEqual([
      'playback.requested',
      'playback.failed',
    ]);
    const failed = events[1];
    expect(failed?.id).toEqual(expect.any(String));
    expect(failed?.correlationId).toBe('corr-fail');
    expect(failed?.causationId).toBe('effect-fail');
    expect(failed?.moduleId).toBe('walkon');
    expect(failed?.connectorId).toBe('agent-audio');
    expect(failed?.payload.sessionId).toBe(33);
    expect(failed?.payload.reason).toBe('unsupported');
  });

  it('treats legacy ping responses as reachable but protocol-incompatible', async () => {
    stubFetch({
      ok: true,
      data: {
        pong: true,
        version: '0.1.0',
      },
    });
    const client = makeClient(db);

    await expect(client.pingInfo()).resolves.toEqual({
      version: '0.1.0',
      protocolVersion: 0,
      supportedPlaybackAckStates: [],
      callbackEventSchemaVersion: 0,
      legacyShape: true,
      authAccepted: true,
    });
  });
});

function makeClient(db: BetterSqliteClient): AgentHttpClient {
  return new AgentHttpClient(
    {
      baseUrl: 'http://agent.test',
      sharedSecret: 'secret',
    },
    getLogger(),
    db
  );
}

function stubFetch(json: unknown): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      text: async () => JSON.stringify(json),
    }))
  );
}

function readEngineEvents(db: BetterSqliteClient): Array<Record<string, any>> {
  return db
    .prepare<[], { data_json: string | null }>(
      "SELECT data_json FROM event_logs WHERE event LIKE 'playback.%' ORDER BY id ASC"
    )
    .all()
    .map((row) => JSON.parse(row.data_json ?? '{}'));
}

function seedUser(db: BetterSqliteClient, id: number, login: string): void {
  db.prepare<[number, string]>(
    'INSERT INTO users (id, twitch_login, is_subscriber) VALUES (?, ?, 1)'
  ).run(id, login);
}
