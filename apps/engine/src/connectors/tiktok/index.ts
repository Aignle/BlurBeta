import { createHash } from 'node:crypto';
import type { InputConnector, Logger, RuntimeStateStore } from '@sie/core';
import {
  createEngineEvent,
  eventSource,
  type EngineEvent,
  type EngineEventSource,
  type IntakeViewerEvent,
  type IntakeViewerEventType,
  type ViewerFollowPayload,
  type ViewerGiftPayload,
  type ViewerIdentity,
  type ViewerLikePayload,
  type ViewerMessagePayload,
  type ViewerSharePayload,
  type ViewerSubscribePayload,
} from '@sie/shared';
import { ManagedConnector } from '../base.js';
import {
  getTikTokFixture,
  listTikTokFixtures,
  type TikTokIntakeEventInput,
} from './fixtures.js';
import type {
  TikTokLiveAdapter,
  TikTokLiveAdapterConfig,
  TikTokRawLiveEvent,
} from './live-adapter.js';

const SUPPORTED_TIKTOK_EVENT_TYPES = [
  'intake.viewer.gift',
  'intake.viewer.message',
  'intake.viewer.follow',
  'intake.viewer.like',
  'intake.viewer.subscribe',
  'intake.viewer.share',
] as const satisfies readonly IntakeViewerEventType[];

const RAW_LOG_MAX_CHARS = 4096;
const RAW_LOG_MAX_ARRAY_ITEMS = 50;
const RAW_SECRET_FIELD_PATTERN = /(secret|token|session|cookie|authorization|password)/i;

export type TikTokConnectorMode = 'disabled' | 'manual' | 'fixture' | 'live';

export interface TikTokConnectorConfig {
  enabled: boolean;
  mode: TikTokConnectorMode;
  username: string;
  reconnectBaseDelayMs: number;
  reconnectMaxDelayMs: number;
  liveConnectTimeoutMs: number;
  eventIdTtlMs: number;
  rawEventLogging: boolean;
}

export interface IntakeIngestionResult {
  eventId: string | null;
  correlationId: string;
  emitted: boolean;
  duplicate: boolean;
  type: IntakeViewerEventType;
  idempotencyKey: string;
  sourceMode: TikTokConnectorMode | 'manual-route' | 'fixture-replay';
}

export interface ReplayFixtureResult {
  fixtureName: string;
  result: IntakeIngestionResult;
}

interface TikTokConnectorDependencies {
  logger?: Logger;
  runtime: RuntimeStateStore;
  emitEvent: (event: EngineEvent) => void | Promise<void>;
  createLiveAdapter?: (config: TikTokLiveAdapterConfig) => TikTokLiveAdapter;
  now?: () => Date;
}

type EventCounters = Record<IntakeViewerEventType, number>;

type ManualInjectionMeta = {
  correlationId?: string;
  causationId?: string;
  actorUserId?: number | null;
  sessionId?: number | null;
};

export class TikTokInputConnector
  extends ManagedConnector
  implements InputConnector
{
  readonly kind = 'input' as const;
  private readonly logger: Logger;
  private readonly runtime: RuntimeStateStore;
  private readonly emitEvent: TikTokConnectorDependencies['emitEvent'];
  private readonly createLiveAdapter?: TikTokConnectorDependencies['createLiveAdapter'];
  private readonly now: NonNullable<TikTokConnectorDependencies['now']>;

  private liveAdapter: TikTokLiveAdapter | null = null;
  private connectPromise: Promise<void> | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttemptCount = 0;
  private connected = false;
  private stopping = false;
  private lastEventAt: string | null = null;
  private lastEmittedEventAt: string | null = null;
  private lastErrorMessage: string | null = null;
  private duplicateSuppressedCount = 0;
  private readonly eventCounters: EventCounters = createEmptyCounters();
  private readonly observedCounters: EventCounters = createEmptyCounters();

  constructor(
    private readonly cfg: TikTokConnectorConfig,
    onHealthChange?: (health: ReturnType<ManagedConnector['getHealth']>) => void,
    deps?: TikTokConnectorDependencies
  ) {
    super('tiktok', 'input', onHealthChange);
    this.logger = deps?.logger ?? consoleBackedLogger();
    this.runtime = deps?.runtime ?? missingRuntimeStore();
    this.emitEvent = deps?.emitEvent ?? (() => undefined);
    this.createLiveAdapter = deps?.createLiveAdapter;
    this.now = deps?.now ?? (() => new Date());
  }

  async start(): Promise<void> {
    this.stopping = false;
    this.clearReconnectTimer();
    this.connected = false;
    this.liveAdapter = null;
    this.lastErrorMessage = null;

    const mode = this.resolvedMode();
    if (mode === 'disabled') {
      this.setHealth(
        'stopped',
        'TikTok intake connector disabled',
        this.healthDetails({ liveReady: false })
      );
      return;
    }

    if (mode === 'manual') {
      this.setHealth(
        'healthy',
        'TikTok intake manual mode ready',
        this.healthDetails({ liveReady: false })
      );
      return;
    }

    if (mode === 'fixture') {
      this.setHealth(
        'healthy',
        'TikTok intake fixture mode ready',
        this.healthDetails({ liveReady: false })
      );
      return;
    }

    if (!this.cfg.username.trim()) {
      this.lastErrorMessage = 'TikTok live mode requires TIKTOK_USERNAME';
      this.setHealth(
        'failed',
        'TikTok live mode missing username',
        this.healthDetails({ liveReady: false })
      );
      return;
    }

    if (!this.createLiveAdapter) {
      this.lastErrorMessage =
        'TikTok live mode is configured, but no live transport adapter is installed in this build';
      this.setHealth(
        'failed',
        'TikTok live mode not available in this build',
        this.healthDetails({ liveReady: false, liveModeSupported: false })
      );
      return;
    }

    await this.connectLive('startup');
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.connected = false;
    this.clearReconnectTimer();
    this.connectPromise = null;
    try {
      await this.liveAdapter?.disconnect();
    } catch (err) {
      this.logger.warn({ err }, 'TikTok live adapter disconnect failed');
    } finally {
      this.liveAdapter = null;
    }
    this.setHealth(
      'stopped',
      'TikTok intake connector stopped',
      this.healthDetails({ liveReady: false })
    );
  }

  async injectManualGift(
    input: unknown,
    meta?: ManualInjectionMeta
  ): Promise<IntakeIngestionResult> {
    return this.ingestEvent(
      createManualGiftEvent(input, this.cfg.rawEventLogging),
      {
        sourceMode: 'manual-route',
        source: eventSource('operator', 'tiktok.manual'),
        ...meta,
      }
    );
  }

  async injectManualMessage(
    input: unknown,
    meta?: ManualInjectionMeta
  ): Promise<IntakeIngestionResult> {
    return this.ingestEvent(
      createManualMessageEvent(input, this.cfg.rawEventLogging),
      {
        sourceMode: 'manual-route',
        source: eventSource('operator', 'tiktok.manual'),
        ...meta,
      }
    );
  }

  async injectManualFollow(
    input: unknown,
    meta?: ManualInjectionMeta
  ): Promise<IntakeIngestionResult> {
    return this.ingestEvent(
      createManualFollowEvent(input, this.cfg.rawEventLogging),
      {
        sourceMode: 'manual-route',
        source: eventSource('operator', 'tiktok.manual'),
        ...meta,
      }
    );
  }

  async injectManualLike(
    input: unknown,
    meta?: ManualInjectionMeta
  ): Promise<IntakeIngestionResult> {
    return this.ingestEvent(
      createManualLikeEvent(input, this.cfg.rawEventLogging),
      {
        sourceMode: 'manual-route',
        source: eventSource('operator', 'tiktok.manual'),
        ...meta,
      }
    );
  }

  async replayFixtures(
    fixtureNames?: readonly string[],
    meta?: ManualInjectionMeta
  ): Promise<ReplayFixtureResult[]> {
    this.ensureFixtureReplayAvailable();
    const fixtures =
      fixtureNames && fixtureNames.length > 0
        ? fixtureNames.map((name) => {
            const fixture = getTikTokFixture(name);
            if (!fixture) {
              throw new IntakeValidationError(`unknown TikTok fixture: ${name}`);
            }
            return fixture;
          })
        : [...listTikTokFixtures()];

    const results: ReplayFixtureResult[] = [];
    for (const fixture of fixtures) {
      const result = await this.ingestEvent(
        maybeStripRaw(fixture.event, this.cfg.rawEventLogging),
        {
          sourceMode: 'fixture-replay',
          source: eventSource('system', 'tiktok.fixture'),
          causationId: meta?.causationId,
          actorUserId: meta?.actorUserId,
          sessionId: meta?.sessionId,
          correlationId: meta?.correlationId,
        }
      );
      results.push({
        fixtureName: fixture.name,
        result,
      });
    }
    return results;
  }

  listFixtures(): readonly string[] {
    return listTikTokFixtures().map((fixture) => fixture.name);
  }

  private async connectLive(reason: 'startup' | 'reconnect'): Promise<void> {
    if (this.stopping || this.resolvedMode() !== 'live' || !this.createLiveAdapter) {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.setHealth(
      reason === 'startup' ? 'starting' : 'degraded',
      reason === 'startup' ? 'connecting to TikTok LIVE' : 'reconnecting to TikTok LIVE',
      this.healthDetails({
        liveReady: false,
      })
    );

    this.connectPromise = (async () => {
      try {
        const adapter = this.createLiveAdapter!({
          username: this.cfg.username,
          connectTimeoutMs: this.cfg.liveConnectTimeoutMs,
        });
        adapter.onEvent(async (event) => {
          await this.ingestEvent(normalizeLiveEvent(event, this.cfg.rawEventLogging), {
            sourceMode: 'live',
            source: eventSource('tiktok', this.cfg.username),
          });
        });
        adapter.onDisconnect((error) => {
          void this.handleLiveDisconnect(error);
        });
        adapter.onError((error) => {
          this.lastErrorMessage = normalizeError(error);
          this.logger.warn({ err: error }, 'TikTok live adapter error');
          this.refreshHealth('degraded');
        });
        await adapter.connect();
        this.liveAdapter = adapter;
        this.connected = true;
        this.reconnectAttemptCount = 0;
        this.lastErrorMessage = null;
        this.setHealth(
          'healthy',
          'TikTok LIVE connected',
          this.healthDetails({
            liveReady: true,
            liveModeSupported: true,
          })
        );
      } catch (err) {
        this.connected = false;
        this.liveAdapter = null;
        this.lastErrorMessage = normalizeError(err);
        this.setHealth(
          'degraded',
          'TikTok LIVE connection failed',
          this.healthDetails({
            liveReady: false,
            liveModeSupported: true,
          })
        );
        this.scheduleReconnect(this.lastErrorMessage);
      } finally {
        this.connectPromise = null;
      }
    })();

    return this.connectPromise;
  }

  private async handleLiveDisconnect(error?: Error): Promise<void> {
    if (this.stopping) {
      return;
    }
    this.connected = false;
    this.liveAdapter = null;
    this.lastErrorMessage = error ? normalizeError(error) : 'TikTok LIVE disconnected';
    this.setHealth(
      'disconnected',
      'TikTok LIVE disconnected',
      this.healthDetails({
        liveReady: false,
        liveModeSupported: !!this.createLiveAdapter,
      })
    );
    this.scheduleReconnect(this.lastErrorMessage);
  }

  private scheduleReconnect(lastError: string): void {
    if (this.stopping || this.resolvedMode() !== 'live' || !this.createLiveAdapter) {
      return;
    }
    if (this.reconnectTimer) {
      return;
    }
    this.reconnectAttemptCount += 1;
    const delayMs = Math.min(
      this.cfg.reconnectMaxDelayMs,
      this.cfg.reconnectBaseDelayMs * 2 ** Math.max(0, this.reconnectAttemptCount - 1)
    );
    this.setHealth(
      'degraded',
      `TikTok LIVE reconnect scheduled in ${delayMs}ms`,
      this.healthDetails({
        liveReady: false,
        reconnectDelayMs: delayMs,
        lastErrorMessage: lastError,
        liveModeSupported: true,
      })
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectLive('reconnect');
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (!this.reconnectTimer) {
      return;
    }
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private refreshHealth(preferredStatus?: 'healthy' | 'degraded'): void {
    const mode = this.resolvedMode();
    if (mode === 'disabled') {
      this.setHealth(
        'stopped',
        'TikTok intake connector disabled',
        this.healthDetails({ liveReady: false })
      );
      return;
    }
    if (mode === 'manual') {
      this.setHealth(
        preferredStatus ?? 'healthy',
        'TikTok intake manual mode ready',
        this.healthDetails({ liveReady: false })
      );
      return;
    }
    if (mode === 'fixture') {
      this.setHealth(
        preferredStatus ?? 'healthy',
        'TikTok intake fixture mode ready',
        this.healthDetails({ liveReady: false })
      );
      return;
    }
    if (this.connected) {
      this.setHealth(
        preferredStatus ?? 'healthy',
        'TikTok LIVE connected',
        this.healthDetails({
          liveReady: true,
          liveModeSupported: true,
          connectionState: 'connected',
        })
      );
      return;
    }
    this.setHealth(
      preferredStatus ?? 'degraded',
      this.lastErrorMessage
        ? 'TikTok LIVE unavailable'
        : 'TikTok LIVE waiting to connect',
      this.healthDetails({
        liveReady: false,
        liveModeSupported: !!this.createLiveAdapter,
        connectionState: this.reconnectTimer ? 'reconnecting' : 'connecting',
      })
    );
  }

  private async ingestEvent(
    input: TikTokIntakeEventInput,
    meta: {
      sourceMode: TikTokConnectorMode | 'manual-route' | 'fixture-replay';
      source: EngineEventSource;
      correlationId?: string;
      causationId?: string;
      actorUserId?: number | null;
      sessionId?: number | null;
    }
  ): Promise<IntakeIngestionResult> {
    this.ensureIntakeAvailable(meta.sourceMode);

    const now = this.now();
    const nowIso = now.toISOString();
    const upstreamEventId = input.upstreamEventId;
    const idempotencyKey =
      upstreamEventId && upstreamEventId.trim().length > 0
        ? `${input.payload.platform}:${input.type}:${upstreamEventId.trim()}`
        : deriveIdempotencyKey(input, now);
    const correlationId =
      meta.correlationId ?? deriveCorrelationId(idempotencyKey);

    this.observedCounters[input.type] += 1;
    this.lastEventAt = nowIso;

    const remembered = this.runtime.rememberIdempotencyKey({
      key: idempotencyKey,
      source: `tiktok:${meta.sourceMode}:${input.type}`,
      firstSeenAt: nowIso,
      expiresAt: new Date(now.getTime() + this.cfg.eventIdTtlMs).toISOString(),
      correlationId,
    });

    await this.emitEvent(
      createEngineEvent({
        type: 'intake.received',
        source: meta.source,
        correlationId,
        ...(meta.causationId ? { causationId: meta.causationId } : {}),
        connectorId: this.id,
        payload: {
          intakeType: input.type,
          ...(upstreamEventId ? { upstreamEventId } : {}),
          duplicate: !remembered,
          sourceMode: meta.sourceMode,
          details: {
            platform: input.payload.platform,
            viewer: summarizeViewer(input.payload.viewer),
            idempotencyKey,
          },
        },
      })
    );

    if (!remembered) {
      this.duplicateSuppressedCount += 1;
      this.logger.info(
        { intakeType: input.type, idempotencyKey, correlationId },
        'TikTok intake duplicate suppressed'
      );
      this.refreshHealth();
      return {
        eventId: null,
        correlationId,
        emitted: false,
        duplicate: true,
        type: input.type,
        idempotencyKey,
        sourceMode: meta.sourceMode,
      };
    }

    const event = createEngineEvent({
      type: input.type,
      source: meta.source,
      correlationId,
      ...(meta.causationId ? { causationId: meta.causationId } : {}),
      connectorId: this.id,
      payload: {
        ...input.payload,
        ...(meta.actorUserId != null ? { actorUserId: meta.actorUserId } : {}),
        ...(meta.sessionId != null ? { sessionId: meta.sessionId } : {}),
      },
    }) as IntakeViewerEvent;

    await this.emitEvent(event);
    this.eventCounters[input.type] += 1;
    this.lastEmittedEventAt = nowIso;
    this.logger.info(
      { intakeType: input.type, eventId: event.id, correlationId, sourceMode: meta.sourceMode },
      'TikTok intake event emitted'
    );
    this.refreshHealth();

    return {
      eventId: event.id,
      correlationId,
      emitted: true,
      duplicate: false,
      type: input.type,
      idempotencyKey,
      sourceMode: meta.sourceMode,
    };
  }

  private ensureIntakeAvailable(sourceMode: TikTokConnectorMode | 'manual-route' | 'fixture-replay'): void {
    const mode = this.resolvedMode();
    if (mode === 'disabled') {
      throw new IntakeValidationError('TikTok intake connector is disabled');
    }
    if (sourceMode === 'fixture-replay' && !this.fixtureReplayAvailable()) {
      throw new IntakeValidationError('TikTok fixture replay is not available in disabled mode');
    }
    if (sourceMode === 'manual-route' && !this.manualInjectionAvailable()) {
      throw new IntakeValidationError('TikTok manual injection is not available');
    }
  }

  private ensureFixtureReplayAvailable(): void {
    this.ensureIntakeAvailable('fixture-replay');
  }

  private resolvedMode(): TikTokConnectorMode {
    if (!this.cfg.enabled) {
      return 'disabled';
    }
    return this.cfg.mode;
  }

  private fixtureReplayAvailable(): boolean {
    return this.resolvedMode() !== 'disabled';
  }

  private manualInjectionAvailable(): boolean {
    return this.resolvedMode() !== 'disabled';
  }

  private healthDetails(extra?: Record<string, unknown>): Record<string, unknown> {
    return {
      enabled: this.cfg.enabled,
      mode: this.resolvedMode(),
      username: this.cfg.username || null,
      connected: this.connected,
      reconnectAttemptCount: this.reconnectAttemptCount,
      lastEventAt: this.lastEventAt,
      lastEmittedEventAt: this.lastEmittedEventAt,
      duplicateSuppressedCount: this.duplicateSuppressedCount,
      eventCounters: { ...this.eventCounters },
      observedEventCounters: { ...this.observedCounters },
      lastErrorMessage: this.lastErrorMessage,
      rawEventLogging: this.cfg.rawEventLogging,
      eventIdTtlMs: this.cfg.eventIdTtlMs,
      fixtureReplayAvailable: this.fixtureReplayAvailable(),
      manualInjectionAvailable: this.manualInjectionAvailable(),
      adapterInstalled: !!this.createLiveAdapter,
      liveModeSupported: !!this.createLiveAdapter,
      liveConnectTimeoutMs: this.cfg.liveConnectTimeoutMs,
      connectionState: this.connected
        ? 'connected'
        : this.reconnectTimer
          ? 'reconnecting'
          : this.resolvedMode() === 'live'
            ? 'connecting'
            : this.resolvedMode(),
      adapterStatus: this.liveAdapter?.getStatus() ?? null,
      supportedEventTypes: [...SUPPORTED_TIKTOK_EVENT_TYPES],
      ...extra,
    };
  }
}

export class IntakeValidationError extends Error {}

function createManualGiftEvent(
  input: unknown,
  rawEventLogging: boolean
): TikTokIntakeEventInput {
  const body = expectRecord(input, 'body');
  const platform = parsePlatform(body.platform, 'manual');
  const viewer = parseViewer(body.viewer, platform);
  const gift = expectRecord(body.gift, 'gift');
  return {
    type: 'intake.viewer.gift',
    upstreamEventId: optionalString(body.upstreamEventId),
    payload: {
      platform,
      viewer,
      gift: {
        id: optionalString(gift.id),
        name: requiredString(gift.name, 'gift.name'),
        count: requiredPositiveNumber(gift.count, 'gift.count'),
        value: optionalNumber(gift.value),
        repeatId: optionalString(gift.repeatId),
        streakId: optionalString(gift.streakId),
        isStreakFinal: optionalBoolean(gift.isStreakFinal),
      },
      rawPlatformEventType: optionalString(body.rawPlatformEventType) ?? 'manual.gift',
      ...(rawEventLogging && 'raw' in body ? { raw: sanitizeRawPayload(body.raw) } : {}),
    },
  };
}

function createManualMessageEvent(
  input: unknown,
  rawEventLogging: boolean
): TikTokIntakeEventInput {
  const body = expectRecord(input, 'body');
  const platform = parsePlatform(body.platform, 'manual');
  const viewer = parseViewer(body.viewer, platform);
  const message = expectRecord(body.message, 'message');
  return {
    type: 'intake.viewer.message',
    upstreamEventId: optionalString(body.upstreamEventId),
    payload: {
      platform,
      viewer,
      message: {
        text: requiredString(message.text, 'message.text'),
      },
      rawPlatformEventType: optionalString(body.rawPlatformEventType) ?? 'manual.message',
      ...(rawEventLogging && 'raw' in body ? { raw: sanitizeRawPayload(body.raw) } : {}),
    },
  };
}

function createManualFollowEvent(
  input: unknown,
  rawEventLogging: boolean
): TikTokIntakeEventInput {
  const body = expectRecord(input, 'body');
  const platform = parsePlatform(body.platform, 'manual');
  const viewer = parseViewer(body.viewer, platform);
  const follow = body.follow == null ? {} : expectRecord(body.follow, 'follow');
  return {
    type: 'intake.viewer.follow',
    upstreamEventId: optionalString(body.upstreamEventId),
    payload: {
      platform,
      viewer,
      follow: {
        count: optionalNumber(follow.count) ?? 1,
      },
      rawPlatformEventType: optionalString(body.rawPlatformEventType) ?? 'manual.follow',
      ...(rawEventLogging && 'raw' in body ? { raw: sanitizeRawPayload(body.raw) } : {}),
    },
  };
}

function createManualLikeEvent(
  input: unknown,
  rawEventLogging: boolean
): TikTokIntakeEventInput {
  const body = expectRecord(input, 'body');
  const platform = parsePlatform(body.platform, 'manual');
  const viewer = parseViewer(body.viewer, platform);
  const like = expectRecord(body.like, 'like');
  return {
    type: 'intake.viewer.like',
    upstreamEventId: optionalString(body.upstreamEventId),
    payload: {
      platform,
      viewer,
      like: {
        count: requiredPositiveNumber(like.count, 'like.count'),
        totalCount: optionalNumber(like.totalCount),
      },
      rawPlatformEventType: optionalString(body.rawPlatformEventType) ?? 'manual.like',
      ...(rawEventLogging && 'raw' in body ? { raw: sanitizeRawPayload(body.raw) } : {}),
    },
  };
}

function parsePlatform(raw: unknown, fallback: ViewerGiftPayload['platform']): ViewerGiftPayload['platform'] {
  if (raw == null || raw === '') {
    return fallback;
  }
  if (
    raw === 'tiktok' ||
    raw === 'twitch' ||
    raw === 'manual' ||
    raw === 'fixture'
  ) {
    return raw;
  }
  throw new IntakeValidationError('platform must be one of tiktok, twitch, manual, fixture');
}

function parseViewer(raw: unknown, platform: ViewerIdentity['platform']): ViewerIdentity {
  const viewer = expectRecord(raw, 'viewer');
  return {
    platform,
    platformUserId: optionalString(viewer.platformUserId),
    displayName: optionalString(viewer.displayName),
    username: optionalString(viewer.username),
  };
}

function maybeStripRaw(
  input: TikTokIntakeEventInput,
  rawEventLogging: boolean
): TikTokIntakeEventInput {
  if (rawEventLogging) {
    const payload = { ...input.payload };
    if ('raw' in payload) {
      (payload as { raw?: unknown }).raw = sanitizeRawPayload(
        (payload as { raw?: unknown }).raw
      );
    }
    return {
      ...input,
      payload,
    } as TikTokIntakeEventInput;
  }
  const payload = { ...input.payload };
  delete (payload as { raw?: unknown }).raw;
  return {
    ...input,
    payload,
  } as TikTokIntakeEventInput;
}

function sanitizeRawPayload(raw: unknown): unknown {
  const sanitized = sanitizeRawValue(raw);
  try {
    const serialized = JSON.stringify(sanitized);
    if (serialized.length <= RAW_LOG_MAX_CHARS) {
      return sanitized;
    }
    return {
      truncated: true,
      originalLength: serialized.length,
      preview: serialized.slice(0, RAW_LOG_MAX_CHARS),
    };
  } catch {
    return {
      truncated: true,
      preview: String(raw).slice(0, RAW_LOG_MAX_CHARS),
    };
  }
}

function sanitizeRawValue(value: unknown): unknown {
  if (value == null) {
    return value;
  }
  if (typeof value === 'string') {
    return value.length > RAW_LOG_MAX_CHARS
      ? `${value.slice(0, RAW_LOG_MAX_CHARS)}...[truncated]`
      : value;
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, RAW_LOG_MAX_ARRAY_ITEMS)
      .map((entry) => sanitizeRawValue(entry));
  }
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (RAW_SECRET_FIELD_PATTERN.test(key)) {
      output[key] = '[redacted]';
      continue;
    }
    output[key] = sanitizeRawValue(entry);
  }
  return output;
}

function deriveIdempotencyKey(input: TikTokIntakeEventInput, now: Date): string {
  const viewer = input.payload.viewer;
  const viewerKey =
    viewer.platformUserId ??
    viewer.username ??
    viewer.displayName ??
    'anonymous';
  const bucketMs = input.type === 'intake.viewer.like' ? 5000 : 2000;
  const bucket = Math.floor(now.getTime() / bucketMs);
  const parts: string[] = [input.payload.platform, input.type, viewerKey];
  if (input.type === 'intake.viewer.gift') {
    parts.push(
      input.payload.gift.id ?? input.payload.gift.name,
      String(input.payload.gift.count),
      input.payload.gift.repeatId ?? '',
      input.payload.gift.streakId ?? '',
      input.payload.gift.isStreakFinal === true ? 'final' : 'nonfinal'
    );
  } else if (input.type === 'intake.viewer.message') {
    parts.push(input.payload.message.text.trim().toLowerCase());
  } else if (input.type === 'intake.viewer.follow') {
    parts.push(String(input.payload.follow.count ?? 1));
  } else if (input.type === 'intake.viewer.like') {
    parts.push(
      String(input.payload.like.count),
      String(input.payload.like.totalCount ?? '')
    );
  } else if (input.type === 'intake.viewer.share') {
    parts.push(
      String(input.payload.share.count ?? 1),
      input.payload.share.target ?? ''
    );
  } else {
    parts.push(
      String(input.payload.subscription.count ?? 1),
      input.payload.subscription.tier ?? ''
    );
  }
  parts.push(String(bucket));
  return `intake:${createHash('sha256').update(parts.join('|')).digest('hex')}`;
}

function deriveCorrelationId(idempotencyKey: string): string {
  const digest = createHash('sha1').update(idempotencyKey).digest('hex');
  return `intake-${digest.slice(0, 16)}`;
}

function summarizeViewer(viewer: ViewerIdentity): Record<string, unknown> {
  return {
    platform: viewer.platform,
    platformUserId: viewer.platformUserId,
    displayName: viewer.displayName,
    username: viewer.username,
  };
}

function normalizeLiveEvent(
  event: TikTokRawLiveEvent,
  rawEventLogging: boolean
): TikTokIntakeEventInput {
  switch (event.type) {
    case 'gift':
      return maybeStripRaw(
        {
          type: 'intake.viewer.gift',
          upstreamEventId: event.upstreamEventId,
          payload: {
            platform: 'tiktok',
            viewer: {
              platform: 'tiktok',
              platformUserId: event.viewer.platformUserId,
              displayName: event.viewer.displayName,
              username: event.viewer.username,
            },
            gift: {
              ...event.gift,
            },
            rawPlatformEventType: event.rawEventType,
            ...(event.raw !== undefined ? { raw: event.raw } : {}),
          },
        },
        rawEventLogging
      );
    case 'message':
      return maybeStripRaw(
        {
          type: 'intake.viewer.message',
          upstreamEventId: event.upstreamEventId,
          payload: {
            platform: 'tiktok',
            viewer: {
              platform: 'tiktok',
              platformUserId: event.viewer.platformUserId,
              displayName: event.viewer.displayName,
              username: event.viewer.username,
            },
            message: {
              ...event.message,
            },
            rawPlatformEventType: event.rawEventType,
            ...(event.raw !== undefined ? { raw: event.raw } : {}),
          },
        },
        rawEventLogging
      );
    case 'follow':
      return maybeStripRaw(
        {
          type: 'intake.viewer.follow',
          upstreamEventId: event.upstreamEventId,
          payload: {
            platform: 'tiktok',
            viewer: {
              platform: 'tiktok',
              platformUserId: event.viewer.platformUserId,
              displayName: event.viewer.displayName,
              username: event.viewer.username,
            },
            follow: {
              ...event.follow,
            },
            rawPlatformEventType: event.rawEventType,
            ...(event.raw !== undefined ? { raw: event.raw } : {}),
          },
        },
        rawEventLogging
      );
    case 'like':
      return maybeStripRaw(
        {
          type: 'intake.viewer.like',
          upstreamEventId: event.upstreamEventId,
          payload: {
            platform: 'tiktok',
            viewer: {
              platform: 'tiktok',
              platformUserId: event.viewer.platformUserId,
              displayName: event.viewer.displayName,
              username: event.viewer.username,
            },
            like: {
              ...event.like,
            },
            rawPlatformEventType: event.rawEventType,
            ...(event.raw !== undefined ? { raw: event.raw } : {}),
          },
        },
        rawEventLogging
      );
    case 'share':
      return maybeStripRaw(
        {
          type: 'intake.viewer.share',
          upstreamEventId: event.upstreamEventId,
          payload: {
            platform: 'tiktok',
            viewer: {
              platform: 'tiktok',
              platformUserId: event.viewer.platformUserId,
              displayName: event.viewer.displayName,
              username: event.viewer.username,
            },
            share: {
              ...event.share,
            },
            rawPlatformEventType: event.rawEventType,
            ...(event.raw !== undefined ? { raw: event.raw } : {}),
          },
        },
        rawEventLogging
      );
    case 'subscribe':
      return maybeStripRaw(
        {
          type: 'intake.viewer.subscribe',
          upstreamEventId: event.upstreamEventId,
          payload: {
            platform: 'tiktok',
            viewer: {
              platform: 'tiktok',
              platformUserId: event.viewer.platformUserId,
              displayName: event.viewer.displayName,
              username: event.viewer.username,
            },
            subscription: {
              ...event.subscription,
            },
            rawPlatformEventType: event.rawEventType,
            ...(event.raw !== undefined ? { raw: event.raw } : {}),
          },
        },
        rawEventLogging
      );
  }
}

function createEmptyCounters(): EventCounters {
  return {
    'intake.viewer.gift': 0,
    'intake.viewer.message': 0,
    'intake.viewer.follow': 0,
    'intake.viewer.like': 0,
    'intake.viewer.subscribe': 0,
    'intake.viewer.share': 0,
  };
}

function expectRecord(raw: unknown, label: string): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new IntakeValidationError(`${label} must be an object`);
  }
  return raw as Record<string, unknown>;
}

function requiredString(raw: unknown, label: string): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new IntakeValidationError(`${label} must be a non-empty string`);
  }
  return raw.trim();
}

function optionalString(raw: unknown): string | undefined {
  if (raw == null || raw === '') {
    return undefined;
  }
  if (typeof raw !== 'string') {
    throw new IntakeValidationError('expected a string value');
  }
  return raw.trim();
}

function requiredPositiveNumber(raw: unknown, label: string): number {
  const value = optionalNumber(raw);
  if (value == null || !Number.isFinite(value) || value <= 0) {
    throw new IntakeValidationError(`${label} must be a positive number`);
  }
  return value;
}

function optionalNumber(raw: unknown): number | undefined {
  if (raw == null || raw === '') {
    return undefined;
  }
  const value =
    typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(value)) {
    throw new IntakeValidationError('expected a numeric value');
  }
  return value;
}

function optionalBoolean(raw: unknown): boolean | undefined {
  if (raw == null || raw === '') {
    return undefined;
  }
  if (typeof raw !== 'boolean') {
    throw new IntakeValidationError('expected a boolean value');
  }
  return raw;
}

function normalizeError(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === 'string') {
    return err;
  }
  return 'unknown TikTok connector error';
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

function missingRuntimeStore(): RuntimeStateStore {
  throw new Error('TikTokInputConnector requires a runtime store');
}

export type {
  TikTokLiveAdapter,
  TikTokLiveAdapterConfig,
  TikTokRawLiveEvent,
} from './live-adapter.js';
