import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getLogger } from '@sie/core';
import { BetterSqliteClient, SqliteRuntimeStateStore, applyMigrations, getCoreMigrations } from '@sie/db';
import type { EngineEvent } from '@sie/shared';
import {
  IntakeValidationError,
  TikTokInputConnector,
  type TikTokConnectorConfig,
  type TikTokLiveAdapter,
  type TikTokLiveAdapterConfig,
  type TikTokRawLiveEvent,
} from './index.js';

const cleanups: Array<() => Promise<void> | void> = [];

describe('TikTokInputConnector', () => {
  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup) {
        await cleanup();
      }
    }
  });

  it('normalizes fixture gift events to intake.viewer.gift', async () => {
    const fixture = createFixture();
    const connector = fixture.createConnector({ mode: 'fixture', rawEventLogging: true });
    await connector.start();

    const replay = await connector.replayFixtures(['gift.basic']);

    expect(replay[0]?.result.emitted).toBe(true);
    const emitted = fixture.events.find((event) => event.type === 'intake.viewer.gift');
    expect(emitted?.type).toBe('intake.viewer.gift');
    expect(emitted?.source.kind).toBe('system');
    expect(emitted?.payload.platform).toBe('fixture');
    expect(emitted?.payload.gift.name).toBe('Galaxy');
    expect(emitted?.payload.raw).toEqual({
      eventId: 'fixture-gift-basic',
      giftName: 'Galaxy',
    });
  });

  it('normalizes fixture message events to intake.viewer.message', async () => {
    const fixture = createFixture();
    const connector = fixture.createConnector({ mode: 'fixture' });
    await connector.start();

    await connector.replayFixtures(['message.basic']);

    const emitted = fixture.events.find((event) => event.type === 'intake.viewer.message');
    expect(emitted?.payload.message.text).toBe('This setup looks wild');
    expect(emitted?.payload.viewer.username).toBe('fixturecomment');
  });

  it('normalizes fixture follow events to intake.viewer.follow', async () => {
    const fixture = createFixture();
    const connector = fixture.createConnector({ mode: 'fixture' });
    await connector.start();

    await connector.replayFixtures(['follow.basic']);

    const emitted = fixture.events.find((event) => event.type === 'intake.viewer.follow');
    expect(emitted?.payload.follow.count).toBe(1);
    expect(emitted?.payload.platform).toBe('fixture');
  });

  it('preserves generalized engine envelope fields on manual events', async () => {
    const fixture = createFixture();
    const connector = fixture.createConnector({ mode: 'manual' });
    await connector.start();

    const result = await connector.injectManualGift(
      {
        correlationId: 'manual-corr',
        viewer: {
          platformUserId: 'manual-user-1',
          displayName: 'Test Viewer',
          username: 'testviewer',
        },
        gift: {
          name: 'Galaxy',
          count: 1,
          value: 1000,
        },
      },
      {
        correlationId: 'manual-corr',
        causationId: 'manual-cause',
        actorUserId: 7,
        sessionId: 3,
      }
    );

    expect(result.emitted).toBe(true);
    const emitted = fixture.events.find((event) => event.type === 'intake.viewer.gift');
    expect(emitted?.id).toBeTruthy();
    expect(emitted?.correlationId).toBe('manual-corr');
    expect(emitted?.causationId).toBe('manual-cause');
    expect(emitted?.connectorId).toBe('tiktok');
    expect(emitted?.payload.actorUserId).toBe(7);
    expect(emitted?.payload.sessionId).toBe(3);
  });

  it('suppresses duplicate intake events using persisted idempotency keys', async () => {
    const fixture = createFixture();
    const connector = fixture.createConnector({ mode: 'manual' });
    await connector.start();

    const first = await connector.injectManualGift({
      upstreamEventId: 'gift-1',
      viewer: {
        platformUserId: 'manual-user-1',
        displayName: 'Test Viewer',
        username: 'testviewer',
      },
      gift: {
        name: 'Galaxy',
        count: 1,
      },
    });
    const second = await connector.injectManualGift({
      upstreamEventId: 'gift-1',
      viewer: {
        platformUserId: 'manual-user-1',
        displayName: 'Test Viewer',
        username: 'testviewer',
      },
      gift: {
        name: 'Galaxy',
        count: 1,
      },
    });

    expect(first.emitted).toBe(true);
    expect(second.emitted).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.correlationId).toBe(first.correlationId);
    const duplicateMeta = fixture.events
      .filter((event) => event.type === 'intake.received')
      .at(-1);
    expect(duplicateMeta?.payload.duplicate).toBe(true);
    expect(connector.getHealth().details?.duplicateSuppressedCount).toBe(1);
  });

  it('preserves idempotency across restart until TTL expiry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sie-tiktok-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const first = openFixture(dir);
    const firstConnector = first.createConnector({ mode: 'manual' });
    await firstConnector.start();
    const firstResult = await firstConnector.injectManualGift({
      upstreamEventId: 'restart-gift',
      viewer: {
        platformUserId: 'manual-user-1',
        displayName: 'Restart Viewer',
        username: 'restartviewer',
      },
      gift: {
        name: 'Galaxy',
        count: 1,
      },
    });
    await firstConnector.stop();
    first.db.close();

    const second = openFixture(dir);
    const secondConnector = second.createConnector({ mode: 'manual' });
    await secondConnector.start();
    const secondResult = await secondConnector.injectManualGift({
      upstreamEventId: 'restart-gift',
      viewer: {
        platformUserId: 'manual-user-1',
        displayName: 'Restart Viewer',
        username: 'restartviewer',
      },
      gift: {
        name: 'Galaxy',
        count: 1,
      },
    });

    expect(firstResult.emitted).toBe(true);
    expect(secondResult.emitted).toBe(false);
    expect(secondResult.duplicate).toBe(true);

    await secondConnector.stop();
    second.db.close();
  });

  it('preserves gift streak fields without interpreting them', async () => {
    const fixture = createFixture();
    const connector = fixture.createConnector({ mode: 'fixture' });
    await connector.start();

    await connector.replayFixtures(['gift.streak.final']);

    const emitted = fixture.events.find((event) => event.type === 'intake.viewer.gift');
    expect(emitted?.payload.gift.repeatId).toBe('repeat-rose-1');
    expect(emitted?.payload.gift.streakId).toBe('streak-rose-1');
    expect(emitted?.payload.gift.isStreakFinal).toBe(true);
  });

  it('isolates raw payloads under payload.raw only', async () => {
    const fixture = createFixture();
    const connector = fixture.createConnector({ mode: 'fixture', rawEventLogging: true });
    await connector.start();

    await connector.replayFixtures(['message.basic']);

    const emitted = fixture.events.find((event) => event.type === 'intake.viewer.message');
    expect(emitted?.payload.raw).toEqual({
      comment: 'This setup looks wild',
    });
    const payload = emitted?.payload as unknown as { comment?: unknown };
    expect(payload.comment).toBeUndefined();
  });

  it('sanitizes and truncates raw payloads when raw logging is enabled', async () => {
    const fixture = createFixture();
    const connector = fixture.createConnector({ mode: 'manual', rawEventLogging: true });
    await connector.start();

    await connector.injectManualMessage({
      viewer: {
        platformUserId: 'manual-user-raw',
        displayName: 'Raw Viewer',
        username: 'rawviewer',
      },
      message: {
        text: 'inspect raw shape',
      },
      raw: {
        sessionToken: 'super-secret-session-token',
        nested: {
          authorization: 'Bearer abc123',
          comment: 'x'.repeat(5000),
        },
      },
    });

    const emitted = fixture.events.find((event) => event.type === 'intake.viewer.message');
    expect(emitted?.payload.raw).toMatchObject({
      truncated: true,
    });
    const preview = (emitted?.payload.raw as Record<string, unknown>).preview as string;
    expect(preview).toContain('[redacted]');
  });

  it('returns a clean validation error for malformed manual payloads', async () => {
    const fixture = createFixture();
    const connector = fixture.createConnector({ mode: 'manual' });
    await connector.start();

    await expect(
      connector.injectManualMessage({
        viewer: {
          platformUserId: 'manual-user-1',
        },
        message: {},
      })
    ).rejects.toBeInstanceOf(IntakeValidationError);
  });

  it('reports mode, counters, last event time, and duplicate count in health', async () => {
    const fixture = createFixture();
    const connector = fixture.createConnector({ mode: 'manual' });
    await connector.start();

    await connector.injectManualLike({
      upstreamEventId: 'like-1',
      viewer: {
        platformUserId: 'manual-user-1',
        displayName: 'Test Viewer',
        username: 'testviewer',
      },
      like: {
        count: 25,
        totalCount: 250,
      },
    });
    await connector.injectManualLike({
      upstreamEventId: 'like-1',
      viewer: {
        platformUserId: 'manual-user-1',
        displayName: 'Test Viewer',
        username: 'testviewer',
      },
      like: {
        count: 25,
        totalCount: 250,
      },
    });

    const health = connector.getHealth();
    expect(health.details?.mode).toBe('manual');
    expect(health.details?.lastEventAt).toBeTruthy();
    expect(health.details?.duplicateSuppressedCount).toBe(1);
    expect((health.details?.eventCounters as Record<string, number>)['intake.viewer.like']).toBe(1);
    expect((health.details?.observedEventCounters as Record<string, number>)['intake.viewer.like']).toBe(2);
  });

  it('normalizes live raw gift events to intake.viewer.gift', async () => {
    const fixture = createFixture();
    const adapter = new FakeTikTokLiveAdapter('fixture-live-user');
    const connector = fixture.createConnector(
      {
        mode: 'live',
        username: 'fixture-live-user',
      },
      {
        createLiveAdapter: () => adapter,
      }
    );

    await connector.start();
    adapter.emitEvent({
      type: 'gift',
      rawEventType: 'gift',
      upstreamEventId: 'live-gift-1',
      viewer: {
        platformUserId: 'tt-live-1',
        displayName: 'Live Gifter',
        username: 'livegifter',
      },
      gift: {
        id: 'gift-1',
        name: 'Galaxy',
        count: 1,
        value: 1000,
        repeatId: 'repeat-1',
        streakId: 'repeat-1',
        isStreakFinal: true,
      },
      raw: {
        giftName: 'Galaxy',
      },
    });
    await tick();

    const emitted = fixture.events.find((event) => event.type === 'intake.viewer.gift');
    expect(emitted?.payload.platform).toBe('tiktok');
    expect(emitted?.payload.gift.name).toBe('Galaxy');
    expect(emitted?.payload.gift.repeatId).toBe('repeat-1');
    expect(emitted?.payload.gift.streakId).toBe('repeat-1');
    expect(emitted?.payload.gift.isStreakFinal).toBe(true);
  });

  it('normalizes live raw comment events to intake.viewer.message', async () => {
    const fixture = createFixture();
    const adapter = new FakeTikTokLiveAdapter('fixture-live-user');
    const connector = fixture.createConnector(
      {
        mode: 'live',
        username: 'fixture-live-user',
      },
      {
        createLiveAdapter: () => adapter,
      }
    );

    await connector.start();
    adapter.emitEvent({
      type: 'message',
      rawEventType: 'chat',
      upstreamEventId: 'live-chat-1',
      viewer: {
        platformUserId: 'tt-live-2',
        displayName: 'Live Commenter',
        username: 'livecommenter',
      },
      message: {
        text: 'hello from live chat',
      },
      raw: {
        comment: 'hello from live chat',
      },
    });
    await tick();

    const emitted = fixture.events.find((event) => event.type === 'intake.viewer.message');
    expect(emitted?.payload.message.text).toBe('hello from live chat');
    expect(emitted?.payload.viewer.username).toBe('livecommenter');
  });

  it('normalizes live raw follow, like, share, and subscribe events', async () => {
    const fixture = createFixture();
    const adapter = new FakeTikTokLiveAdapter('fixture-live-user');
    const connector = fixture.createConnector(
      {
        mode: 'live',
        username: 'fixture-live-user',
      },
      {
        createLiveAdapter: () => adapter,
      }
    );

    await connector.start();
    adapter.emitEvent({
      type: 'follow',
      rawEventType: 'follow',
      upstreamEventId: 'live-follow-1',
      viewer: {
        platformUserId: 'tt-follow-1',
        displayName: 'Live Follow',
        username: 'livefollow',
      },
      follow: { count: 1 },
    });
    adapter.emitEvent({
      type: 'like',
      rawEventType: 'like',
      upstreamEventId: 'live-like-1',
      viewer: {
        platformUserId: 'tt-like-1',
        displayName: 'Live Liker',
        username: 'liveliker',
      },
      like: {
        count: 25,
        totalCount: 2500,
      },
    });
    adapter.emitEvent({
      type: 'share',
      rawEventType: 'share',
      upstreamEventId: 'live-share-1',
      viewer: {
        platformUserId: 'tt-share-1',
        displayName: 'Live Sharer',
        username: 'livesharer',
      },
      share: {
        count: 1,
        target: 'pm_mt_guidance_share',
      },
    });
    adapter.emitEvent({
      type: 'subscribe',
      rawEventType: 'subscribe',
      upstreamEventId: 'live-sub-1',
      viewer: {
        platformUserId: 'tt-sub-1',
        displayName: 'Live Subscriber',
        username: 'livesubscriber',
      },
      subscription: {
        tier: '3',
        count: 1,
        message: 'subscribed!',
      },
    });
    await tick();

    expect(fixture.events.some((event) => event.type === 'intake.viewer.follow')).toBe(true);
    expect(fixture.events.some((event) => event.type === 'intake.viewer.like')).toBe(true);
    expect(fixture.events.some((event) => event.type === 'intake.viewer.share')).toBe(true);
    expect(fixture.events.some((event) => event.type === 'intake.viewer.subscribe')).toBe(true);
  });

  it('includes live raw payloads only when raw logging is enabled', async () => {
    const withRaw = createFixture();
    const adapterWithRaw = new FakeTikTokLiveAdapter('fixture-live-user');
    const rawConnector = withRaw.createConnector(
      {
        mode: 'live',
        username: 'fixture-live-user',
        rawEventLogging: true,
      },
      {
        createLiveAdapter: () => adapterWithRaw,
      }
    );
    await rawConnector.start();
    adapterWithRaw.emitEvent({
      type: 'message',
      rawEventType: 'chat',
      upstreamEventId: 'live-raw-on',
      viewer: {
        username: 'rawon',
      },
      message: {
        text: 'raw on',
      },
      raw: {
        comment: 'raw on',
      },
    });
    await tick();
    expect(withRaw.events.find((event) => event.type === 'intake.viewer.message')?.payload.raw).toEqual({
      comment: 'raw on',
    });

    const withoutRaw = createFixture();
    const adapterWithoutRaw = new FakeTikTokLiveAdapter('fixture-live-user');
    const noRawConnector = withoutRaw.createConnector(
      {
        mode: 'live',
        username: 'fixture-live-user',
        rawEventLogging: false,
      },
      {
        createLiveAdapter: () => adapterWithoutRaw,
      }
    );
    await noRawConnector.start();
    adapterWithoutRaw.emitEvent({
      type: 'message',
      rawEventType: 'chat',
      upstreamEventId: 'live-raw-off',
      viewer: {
        username: 'rawoff',
      },
      message: {
        text: 'raw off',
      },
      raw: {
        comment: 'raw off',
      },
    });
    await tick();
    expect(withoutRaw.events.find((event) => event.type === 'intake.viewer.message')?.payload.raw).toBeUndefined();
  });

  it('suppresses duplicate live events using persisted idempotency keys', async () => {
    const fixture = createFixture();
    const adapter = new FakeTikTokLiveAdapter('fixture-live-user');
    const connector = fixture.createConnector(
      {
        mode: 'live',
        username: 'fixture-live-user',
      },
      {
        createLiveAdapter: () => adapter,
      }
    );

    await connector.start();
    const duplicateEvent: TikTokRawLiveEvent = {
      type: 'gift',
      rawEventType: 'gift',
      upstreamEventId: 'live-dup-gift',
      viewer: {
        username: 'dupuser',
      },
      gift: {
        name: 'Galaxy',
        count: 1,
      },
    };
    adapter.emitEvent(duplicateEvent);
    adapter.emitEvent(duplicateEvent);
    await tick();

    const normalized = fixture.events.filter((event) => event.type === 'intake.viewer.gift');
    expect(normalized).toHaveLength(1);
    expect(connector.getHealth().details?.duplicateSuppressedCount).toBe(1);
  });

  it('updates health on live disconnect and reconnect attempts without crashing', async () => {
    const fixture = createFixture();
    const adapter = new FakeTikTokLiveAdapter('fixture-live-user');
    const connector = fixture.createConnector(
      {
        mode: 'live',
        username: 'fixture-live-user',
        reconnectBaseDelayMs: 25,
        reconnectMaxDelayMs: 25,
      },
      {
        createLiveAdapter: () => adapter,
      }
    );

    await connector.start();
    adapter.emitDisconnect(new Error('socket dropped'));
    await tick();

    expect(['disconnected', 'degraded']).toContain(connector.getHealth().status);
    expect(String(connector.getHealth().details?.lastErrorMessage)).toContain('socket dropped');
  });

  it('does not crash on live connection failure and reports degraded or failed health', async () => {
    const fixture = createFixture();
    const connector = fixture.createConnector(
      {
        mode: 'live',
        username: 'fixture-live-user',
        reconnectBaseDelayMs: 25,
        reconnectMaxDelayMs: 25,
      },
      {
        createLiveAdapter: () => {
          throw new Error('simulated TikTok live connect failure');
        },
      }
    );

    await connector.start();

    expect(['degraded', 'failed']).toContain(connector.getHealth().status);
    expect(String(connector.getHealth().details?.lastErrorMessage)).toContain('simulated TikTok');
  });
});

function createFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'sie-tiktok-'));
  const fixture = openFixture(dir);
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  cleanups.push(() => fixture.db.close());
  return fixture;
}

function openFixture(dir: string) {
  const db = new BetterSqliteClient(join(dir, 'engine.sqlite'));
  applyMigrations(db, getCoreMigrations(), getLogger());
  const runtime = new SqliteRuntimeStateStore(db);
  const events: EngineEvent[] = [];

  return {
    dir,
    db,
    runtime,
    events,
    createConnector(
      overrides?: Partial<TikTokConnectorConfig>,
      deps?: Partial<{
        createLiveAdapter: (config: TikTokLiveAdapterConfig) => TikTokLiveAdapter;
      }>
    ) {
      const connector = new TikTokInputConnector(
        {
          enabled: true,
          mode: 'manual',
          username: '',
          reconnectBaseDelayMs: 50,
          reconnectMaxDelayMs: 250,
          liveConnectTimeoutMs: 500,
          eventIdTtlMs: 600_000,
          rawEventLogging: false,
          ...overrides,
        },
        undefined,
        {
          logger: getLogger(),
          runtime,
          emitEvent: async (event) => {
            events.push(event);
          },
          ...(deps?.createLiveAdapter
            ? { createLiveAdapter: deps.createLiveAdapter }
            : {}),
        }
      );
      cleanups.push(async () => {
        await connector.stop();
      });
      return connector;
    },
  };
}

class FakeTikTokLiveAdapter implements TikTokLiveAdapter {
  private readonly eventHandlers = new Set<(event: TikTokRawLiveEvent) => void | Promise<void>>();
  private readonly errorHandlers = new Set<(error: Error) => void>();
  private readonly disconnectHandlers = new Set<(error?: Error) => void>();
  private connected = false;

  constructor(private readonly username: string) {}

  async connect(): Promise<void> {
    this.connected = true;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
  }

  getStatus() {
    return {
      username: this.username,
      connected: this.connected,
      roomId: this.connected ? 'room-1' : null,
      transport: 'websocket' as const,
      lastConnectedAt: this.connected ? new Date().toISOString() : null,
      lastErrorMessage: null,
    };
  }

  onEvent(handler: (event: TikTokRawLiveEvent) => void | Promise<void>): void {
    this.eventHandlers.add(handler);
  }

  onError(handler: (error: Error) => void): void {
    this.errorHandlers.add(handler);
  }

  onDisconnect(handler: (error?: Error) => void): void {
    this.disconnectHandlers.add(handler);
  }

  emitEvent(event: TikTokRawLiveEvent): void {
    for (const handler of this.eventHandlers) {
      void handler(event);
    }
  }

  emitDisconnect(error?: Error): void {
    this.connected = false;
    for (const handler of this.disconnectHandlers) {
      handler(error);
    }
  }

  emitError(error: Error): void {
    for (const handler of this.errorHandlers) {
      handler(error);
    }
  }
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}
