import { createRequire } from 'node:module';
import type { Logger } from '@sie/core';

const require = createRequire(import.meta.url);
const { WebcastPushConnection } = require('tiktok-live-connector') as typeof import('tiktok-live-connector');

export type TikTokRawLiveEvent =
  | {
      type: 'gift';
      rawEventType: 'gift';
      upstreamEventId?: string;
      occurredAt?: string;
      viewer: TikTokRawViewer;
      gift: {
        id?: string;
        name: string;
        count: number;
        value?: number;
        repeatId?: string;
        streakId?: string;
        isStreakFinal?: boolean;
      };
      raw?: unknown;
    }
  | {
      type: 'message';
      rawEventType: 'chat';
      upstreamEventId?: string;
      occurredAt?: string;
      viewer: TikTokRawViewer;
      message: {
        text: string;
      };
      raw?: unknown;
    }
  | {
      type: 'follow';
      rawEventType: 'follow';
      upstreamEventId?: string;
      occurredAt?: string;
      viewer: TikTokRawViewer;
      follow: {
        count?: number;
      };
      raw?: unknown;
    }
  | {
      type: 'like';
      rawEventType: 'like';
      upstreamEventId?: string;
      occurredAt?: string;
      viewer: TikTokRawViewer;
      like: {
        count: number;
        totalCount?: number;
      };
      raw?: unknown;
    }
  | {
      type: 'share';
      rawEventType: 'share';
      upstreamEventId?: string;
      occurredAt?: string;
      viewer: TikTokRawViewer;
      share: {
        count?: number;
        target?: string;
      };
      raw?: unknown;
    }
  | {
      type: 'subscribe';
      rawEventType: 'subscribe';
      upstreamEventId?: string;
      occurredAt?: string;
      viewer: TikTokRawViewer;
      subscription: {
        tier?: string;
        count?: number;
        message?: string;
      };
      raw?: unknown;
    };

export interface TikTokRawViewer {
  platformUserId?: string;
  displayName?: string;
  username?: string;
}

export interface TikTokLiveAdapterStatus {
  username: string;
  connected: boolean;
  roomId: string | null;
  transport: 'websocket' | 'polling' | 'unknown';
  lastConnectedAt: string | null;
  lastErrorMessage: string | null;
}

export interface TikTokLiveAdapter {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  getStatus(): TikTokLiveAdapterStatus;
  onEvent(handler: (event: TikTokRawLiveEvent) => void | Promise<void>): void;
  onError(handler: (error: Error) => void): void;
  onDisconnect(handler: (error?: Error) => void): void;
}

export interface TikTokLiveAdapterConfig {
  username: string;
  connectTimeoutMs: number;
}

export interface TikTokLiveAdapterDependencies {
  logger?: Logger;
  connectionFactory?: (
    username: string,
    options: Record<string, unknown>
  ) => TikTokLibraryConnection;
  now?: () => Date;
}

interface TikTokLibraryConnection {
  on(event: string, handler: (payload: unknown) => void): unknown;
  connect(roomId?: string): Promise<unknown>;
  disconnect(): void;
  getState?: () => unknown;
  removeAllListeners?: () => void;
}

export function createTikTokLiveAdapter(
  config: TikTokLiveAdapterConfig,
  deps?: TikTokLiveAdapterDependencies
): TikTokLiveAdapter {
  return new DefaultTikTokLiveAdapter(config, deps);
}

class DefaultTikTokLiveAdapter implements TikTokLiveAdapter {
  private readonly logger: Logger;
  private readonly now: NonNullable<TikTokLiveAdapterDependencies['now']>;
  private readonly connectionFactory: NonNullable<
    TikTokLiveAdapterDependencies['connectionFactory']
  >;
  private readonly eventHandlers = new Set<
    (event: TikTokRawLiveEvent) => void | Promise<void>
  >();
  private readonly errorHandlers = new Set<(error: Error) => void>();
  private readonly disconnectHandlers = new Set<(error?: Error) => void>();

  private connection: TikTokLibraryConnection | null = null;
  private connected = false;
  private manualDisconnect = false;
  private roomId: string | null = null;
  private transport: TikTokLiveAdapterStatus['transport'] = 'unknown';
  private lastConnectedAt: string | null = null;
  private lastErrorMessage: string | null = null;
  private disconnectNotified = false;

  constructor(
    private readonly config: TikTokLiveAdapterConfig,
    deps?: TikTokLiveAdapterDependencies
  ) {
    this.logger = deps?.logger ?? consoleBackedLogger();
    this.now = deps?.now ?? (() => new Date());
    this.connectionFactory =
      deps?.connectionFactory ??
      ((username, options) =>
        new WebcastPushConnection(username, options as ConstructorParameters<typeof WebcastPushConnection>[1]));
  }

  async connect(): Promise<void> {
    this.manualDisconnect = false;
    this.disconnectNotified = false;
    this.lastErrorMessage = null;
    const connection = this.connectionFactory(this.config.username, {
      processInitialData: false,
      fetchRoomInfoOnConnect: true,
      enableExtendedGiftInfo: true,
      enableWebsocketUpgrade: true,
      enableRequestPolling: true,
      requestOptions: {
        timeout: this.config.connectTimeoutMs,
      },
      websocketOptions: {
        timeout: this.config.connectTimeoutMs,
      },
    });
    this.connection = connection;
    this.attachListeners(connection);

    try {
      const state = (await withTimeout(
        connection.connect(),
        this.config.connectTimeoutMs,
        `TikTok LIVE connect timed out after ${this.config.connectTimeoutMs}ms`
      )) as Record<string, unknown> | undefined;
      this.connected = true;
      this.roomId = asString(state?.roomId) ?? null;
      this.transport =
        state?.upgradedToWebsocket === true
          ? 'websocket'
          : state?.upgradedToWebsocket === false
            ? 'polling'
            : inferTransport(connection.getState?.());
      this.lastConnectedAt = this.now().toISOString();
      this.lastErrorMessage = null;
    } catch (err) {
      this.connected = false;
      this.roomId = null;
      this.transport = 'unknown';
      this.lastErrorMessage = normalizeError(err);
      this.cleanupConnection();
      throw normalizeAdapterError(err);
    }
  }

  async disconnect(): Promise<void> {
    this.manualDisconnect = true;
    this.connected = false;
    this.roomId = null;
    this.transport = 'unknown';
    if (!this.connection) {
      return;
    }
    try {
      this.connection.disconnect();
    } finally {
      this.cleanupConnection();
    }
  }

  getStatus(): TikTokLiveAdapterStatus {
    return {
      username: this.config.username,
      connected: this.connected,
      roomId: this.roomId,
      transport: this.transport,
      lastConnectedAt: this.lastConnectedAt,
      lastErrorMessage: this.lastErrorMessage,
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

  private attachListeners(connection: TikTokLibraryConnection): void {
    connection.on('connected', (state) => {
      const details = asRecord(state);
      this.connected = true;
      this.roomId = asString(details?.roomId) ?? this.roomId;
      this.transport =
        details?.upgradedToWebsocket === true
          ? 'websocket'
          : details?.upgradedToWebsocket === false
            ? 'polling'
            : inferTransport(connection.getState?.());
      this.lastConnectedAt = this.now().toISOString();
      this.lastErrorMessage = null;
      this.disconnectNotified = false;
    });

    connection.on('websocketConnected', () => {
      this.transport = 'websocket';
    });

    connection.on('chat', (payload) => {
      this.forwardEvent(normalizeChatPayload(payload));
    });
    connection.on('gift', (payload) => {
      this.forwardEvent(normalizeGiftPayload(payload));
    });
    connection.on('follow', (payload) => {
      this.forwardEvent(normalizeFollowPayload(payload));
    });
    connection.on('like', (payload) => {
      this.forwardEvent(normalizeLikePayload(payload));
    });
    connection.on('share', (payload) => {
      this.forwardEvent(normalizeSharePayload(payload));
    });
    connection.on('subscribe', (payload) => {
      this.forwardEvent(normalizeSubscribePayload(payload));
    });

    connection.on('streamEnd', () => {
      this.handleDisconnect(new Error('TikTok LIVE stream ended'));
    });
    connection.on('disconnected', () => {
      this.handleDisconnect(new Error('TikTok LIVE disconnected'));
    });
    connection.on('error', (payload) => {
      const error = normalizeAdapterError(payload);
      this.lastErrorMessage = error.message;
      for (const handler of this.errorHandlers) {
        handler(error);
      }
    });
  }

  private forwardEvent(event: TikTokRawLiveEvent | null): void {
    if (!event) {
      return;
    }
    void (async () => {
      for (const handler of this.eventHandlers) {
        await handler(event);
      }
    })().catch((err) => {
      const error = normalizeAdapterError(err);
      this.lastErrorMessage = error.message;
      for (const handler of this.errorHandlers) {
        handler(error);
      }
    });
  }

  private handleDisconnect(error?: Error): void {
    if (this.manualDisconnect || this.disconnectNotified) {
      return;
    }
    this.disconnectNotified = true;
    this.connected = false;
    this.roomId = null;
    this.transport = 'unknown';
    this.lastErrorMessage = error?.message ?? 'TikTok LIVE disconnected';
    for (const handler of this.disconnectHandlers) {
      handler(error);
    }
    this.cleanupConnection();
  }

  private cleanupConnection(): void {
    try {
      this.connection?.removeAllListeners?.();
    } catch (err) {
      this.logger.debug({ err }, 'TikTok live adapter listener cleanup failed');
    }
    this.connection = null;
  }
}

function normalizeGiftPayload(payload: unknown): TikTokRawLiveEvent | null {
  const data = asRecord(payload);
  const extendedGiftInfo = asRecord(data?.extendedGiftInfo);
  const rawGift = asRecord(data?.gift);
  const count = coerceNumber(data?.repeatCount) ?? coerceNumber(data?.diamondCount) ?? 1;
  const repeatId = asString(data?.groupId) ?? undefined;
  const isStreakFinal = typeof data?.repeatEnd === 'boolean' ? data.repeatEnd : undefined;
  return {
    type: 'gift',
    rawEventType: 'gift',
    upstreamEventId: buildUpstreamEventId('gift', data, [repeatId, String(count), isStreakFinal === true ? 'final' : 'progress']),
    occurredAt: toOccurredAt(data?.createTime),
    viewer: buildViewer(data),
    gift: {
      id: asString(data?.giftId) ?? asString(rawGift?.gift_id),
      name:
        asString(data?.giftName) ??
        asString(extendedGiftInfo?.name) ??
        asString(rawGift?.name) ??
        `gift:${asString(data?.giftId) ?? 'unknown'}`,
      count,
      value:
        coerceNumber(data?.diamondCount) ??
        coerceNumber(extendedGiftInfo?.diamond_count) ??
        coerceNumber(rawGift?.diamond_count),
      repeatId,
      streakId: repeatId,
      isStreakFinal,
    },
    raw: payload,
  };
}

function normalizeChatPayload(payload: unknown): TikTokRawLiveEvent | null {
  const data = asRecord(payload);
  const text = asString(data?.comment);
  if (!text) {
    return null;
  }
  return {
    type: 'message',
    rawEventType: 'chat',
    upstreamEventId: buildUpstreamEventId('chat', data, [text]),
    occurredAt: toOccurredAt(data?.createTime),
    viewer: buildViewer(data),
    message: {
      text,
    },
    raw: payload,
  };
}

function normalizeFollowPayload(payload: unknown): TikTokRawLiveEvent | null {
  const data = asRecord(payload);
  return {
    type: 'follow',
    rawEventType: 'follow',
    upstreamEventId: buildUpstreamEventId('follow', data),
    occurredAt: toOccurredAt(data?.createTime),
    viewer: buildViewer(data),
    follow: {
      count: 1,
    },
    raw: payload,
  };
}

function normalizeLikePayload(payload: unknown): TikTokRawLiveEvent | null {
  const data = asRecord(payload);
  const likeCount = coerceNumber(data?.likeCount);
  if (!likeCount || likeCount <= 0) {
    return null;
  }
  return {
    type: 'like',
    rawEventType: 'like',
    upstreamEventId: buildUpstreamEventId('like', data, [String(likeCount), asString(data?.totalLikeCount)]),
    occurredAt: toOccurredAt(data?.createTime),
    viewer: buildViewer(data),
    like: {
      count: likeCount,
      totalCount: coerceNumber(data?.totalLikeCount),
    },
    raw: payload,
  };
}

function normalizeSharePayload(payload: unknown): TikTokRawLiveEvent | null {
  const data = asRecord(payload);
  return {
    type: 'share',
    rawEventType: 'share',
    upstreamEventId: buildUpstreamEventId('share', data, [asString(data?.displayType)]),
    occurredAt: toOccurredAt(data?.createTime),
    viewer: buildViewer(data),
    share: {
      count: 1,
      target: asString(data?.displayType) ?? asString(data?.label),
    },
    raw: payload,
  };
}

function normalizeSubscribePayload(payload: unknown): TikTokRawLiveEvent | null {
  const data = asRecord(payload);
  return {
    type: 'subscribe',
    rawEventType: 'subscribe',
    upstreamEventId: buildUpstreamEventId('subscribe', data, [asString(data?.subMonth), asString(data?.oldSubscribeStatus)]),
    occurredAt: toOccurredAt(data?.createTime),
    viewer: buildViewer(data),
    subscription: {
      tier: asString(data?.subMonth),
      count: 1,
      message: asString(data?.label),
    },
    raw: payload,
  };
}

function buildViewer(data: Record<string, unknown> | null): TikTokRawViewer {
  return {
    platformUserId: asString(data?.userId),
    displayName: asString(data?.nickname),
    username: asString(data?.uniqueId),
  };
}

function buildUpstreamEventId(
  prefix: string,
  data: Record<string, unknown> | null,
  extraParts: Array<string | undefined | null> = []
): string | undefined {
  const primary =
    asString(data?.msgId) ??
    asString(data?.groupId) ??
    asString(data?.createTime) ??
    asString(data?.logId);
  const viewer = asString(data?.userId) ?? asString(data?.uniqueId) ?? 'anonymous';
  const parts = [prefix, primary ?? viewer, viewer, ...extraParts.filter((part) => !!part)];
  return parts.join(':');
}

function toOccurredAt(raw: unknown): string | undefined {
  const numeric = coerceNumber(raw);
  if (!numeric) {
    return undefined;
  }
  const millis = numeric > 1_000_000_000_000 ? numeric : numeric * 1000;
  return new Date(millis).toISOString();
}

function inferTransport(state: unknown): TikTokLiveAdapterStatus['transport'] {
  const record = asRecord(state);
  if (record?.upgradedToWebsocket === true) {
    return 'websocket';
  }
  if (record?.upgradedToWebsocket === false) {
    return 'polling';
  }
  return 'unknown';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function coerceNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return undefined;
}

function normalizeError(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === 'string') {
    return err;
  }
  return 'unknown TikTok live adapter error';
}

function normalizeAdapterError(err: unknown): Error {
  return err instanceof Error ? err : new Error(normalizeError(err));
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function consoleBackedLogger(): Logger {
  return {
    info: console.log,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
    fatal: console.error,
    trace: console.debug,
    child: () => consoleBackedLogger(),
    level: 'info',
    silent: () => consoleBackedLogger(),
  } as unknown as Logger;
}
