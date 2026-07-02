/**
 * HTTP client for the Gaming PC agent. Implements the AgentClient interface
 * used by engine-owned output connectors.
 */

import { randomUUID } from 'node:crypto';
import {
  AGENT_SECRET_HEADER,
  createEngineEvent,
  eventSource,
  type AgentResponse,
  type PingResponse,
  type PlaybackAck,
  type PlaybackTelemetryMeta,
  type StartedPlaybackAck,
  type StatusResponse,
} from '@sie/shared';
import {
  emitEngineEvent,
  type AgentClient,
  type DbClient,
  type Logger,
  writeEventLog,
} from '@sie/core';

const DEFAULT_TIMEOUT_MS = 4000;
type PlayData = PlaybackAck;
type TestData = StartedPlaybackAck;

interface RequestResult<T> {
  response: AgentResponse<T>;
  networkError: boolean;
}

export class AgentHttpClient implements AgentClient {
  constructor(
    private readonly cfg: { baseUrl: string; sharedSecret: string },
    private readonly logger: Logger,
    private readonly db: DbClient
  ) {}

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown
  ): Promise<RequestResult<T>> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), DEFAULT_TIMEOUT_MS);
    try {
      const res = await fetch(`${this.cfg.baseUrl}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          [AGENT_SECRET_HEADER]: this.cfg.sharedSecret,
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      const text = await res.text();
      try {
        return { response: JSON.parse(text) as AgentResponse<T>, networkError: false };
      } catch {
        writeEventLog(this.db, {
          level: 'error',
          module: 'engine',
          event: 'agent.badJson',
          data: { path, bodyPreview: text.slice(0, 200) },
        });
        return {
          response: {
            ok: false,
            code: 'internal',
            message: `Bad JSON from agent: ${text.slice(0, 200)}`,
          },
          networkError: false,
        };
      }
    } catch (err) {
      this.logger.error({ err, path }, 'agent request failed');
      writeEventLog(this.db, {
        level: 'error',
        module: 'engine',
        event: 'agent.requestFailed',
        data: { path, message: (err as Error).message },
      });
      return {
        response: { ok: false, code: 'internal', message: (err as Error).message },
        networkError: true,
      };
    } finally {
      clearTimeout(t);
    }
  }

  async ping(): Promise<boolean> {
    return (await this.pingInfo()) != null;
  }

  async pingInfo(): Promise<{
    version: string;
    protocolVersion: number;
    supportedPlaybackAckStates: readonly string[];
    callbackEventSchemaVersion: number;
    legacyShape?: boolean;
    authAccepted?: boolean;
  } | null> {
    const { response: r, networkError } = await this.request<{
      pong: true;
      version: string;
      protocol?: {
        version: string;
        protocolVersion: number;
        supportedPlaybackAckStates: readonly string[];
        callbackEventSchemaVersion: number;
      };
    }>('GET', '/ping');
    if (!r.ok) {
      if (networkError) return null;
      if (r.code === 'unauthorized') {
        return {
          version: 'unknown',
          protocolVersion: 0,
          supportedPlaybackAckStates: [],
          callbackEventSchemaVersion: 0,
          authAccepted: false,
        };
      }
      return null;
    }
    if (!r.data.protocol) {
      return {
        version: r.data.version ?? 'unknown',
        protocolVersion: 0,
        supportedPlaybackAckStates: [],
        callbackEventSchemaVersion: 0,
        legacyShape: true,
        authAccepted: true,
      };
    }
    return {
      version: r.data.protocol.version,
      protocolVersion: r.data.protocol.protocolVersion,
      supportedPlaybackAckStates: [...r.data.protocol.supportedPlaybackAckStates],
      callbackEventSchemaVersion: r.data.protocol.callbackEventSchemaVersion,
      authAccepted: true,
    };
  }

  async status(): Promise<{
    playing: boolean;
    currentFile: string | null;
    queueLength: number;
    cooldownRemainingSeconds: number;
    audioCommand?: string;
    audioCommandBinary?: string;
    audioCommandAvailable?: boolean;
    audioCommandPath?: string | null;
    audioCommandMessage?: string;
    version?: string;
    protocolVersion?: number;
    callbackEventSchemaVersion?: number;
    supportedPlaybackAckStates?: readonly string[];
  } | null> {
    const { response: r } = await this.request<{
      playing: boolean;
      currentFile: string | null;
      queueLength: number;
      cooldownRemainingSeconds: number;
      audioCommand?: string;
      audioCommandBinary?: string;
      audioCommandAvailable?: boolean;
      audioCommandPath?: string | null;
      audioCommandMessage?: string;
      version: string;
      protocolVersion: number;
      callbackEventSchemaVersion: number;
      supportedPlaybackAckStates: readonly string[];
    }>('GET', '/status');
    if (!r.ok) return null;
    return {
      playing: r.data.playing,
      currentFile: r.data.currentFile,
      queueLength: r.data.queueLength ?? 0,
      cooldownRemainingSeconds: r.data.cooldownRemainingSeconds ?? 0,
      audioCommand: r.data.audioCommand,
      audioCommandBinary: r.data.audioCommandBinary,
      audioCommandAvailable: r.data.audioCommandAvailable,
      audioCommandPath: r.data.audioCommandPath,
      audioCommandMessage: r.data.audioCommandMessage,
      version: r.data.version,
      protocolVersion: r.data.protocolVersion,
      callbackEventSchemaVersion: r.data.callbackEventSchemaVersion,
      supportedPlaybackAckStates: r.data.supportedPlaybackAckStates,
    };
  }

  async play(
    filename: string,
    opts?: {
      volume?: number;
      allowOverlap?: boolean;
      telemetry?: PlaybackTelemetryMeta;
    }
  ): Promise<{
    ok: boolean;
    ack?: PlaybackAck;
    status?: PlaybackAck['status'];
    playbackId?: string;
    code?: string;
    message?: string;
    reason?: 'cooldown' | 'invalid_request' | 'engine_busy' | 'unsupported';
    queuePosition?: number;
    queuedAt?: number;
    startedAt?: number;
    attempts?: number;
    retried?: boolean;
  }> {
    const requestId = randomUUID();
    const correlationId = opts?.telemetry?.correlationId ?? randomUUID();
    const source = opts?.telemetry?.source ?? eventSource('agent', 'agent.play');
    const actorUserId = opts?.telemetry?.actorUserId ?? null;
    const sessionId = opts?.telemetry?.sessionId ?? null;

    emitEngineEvent(
      this.db,
      createEngineEvent({
        type: 'playback.requested',
        source,
        correlationId,
        ...(opts?.telemetry?.causationId ? { causationId: opts.telemetry.causationId } : {}),
        ...(opts?.telemetry?.moduleId ? { moduleId: opts.telemetry.moduleId } : {}),
        connectorId: 'agent-audio',
        payload: {
          requestId,
          filename,
          mode: 'play' as const,
          requestedAt: Math.floor(Date.now() / 1000),
          actorUserId,
          sessionId,
        },
      })
    );

    const requestBody = {
      filename,
      ...(opts?.volume != null ? { volume: opts.volume } : {}),
      ...(opts?.allowOverlap != null ? { allowOverlap: opts.allowOverlap } : {}),
      telemetry: {
        source,
        correlationId,
        ...(opts?.telemetry?.causationId ? { causationId: opts.telemetry.causationId } : {}),
        ...(opts?.telemetry?.moduleId ? { moduleId: opts.telemetry.moduleId } : {}),
        actorUserId,
        sessionId,
      },
    };

    const first = await this.request<PlayData>('POST', '/play', requestBody);
    if (first.response.ok) {
      return this.resultFromAck(first.response.data, {
        attempts: 1,
        retried: false,
        requestId,
        source,
        correlationId,
        causationId: opts?.telemetry?.causationId,
        moduleId: opts?.telemetry?.moduleId,
        filename,
        actorUserId,
        sessionId,
      });
    }

    if (!first.networkError) {
      emitEngineEvent(
        this.db,
        createEngineEvent({
          type: 'playback.failed',
          source,
          correlationId,
          ...(opts?.telemetry?.causationId ? { causationId: opts.telemetry.causationId } : {}),
          ...(opts?.telemetry?.moduleId ? { moduleId: opts.telemetry.moduleId } : {}),
          connectorId: 'agent-audio',
          payload: {
            requestId,
            filename,
            failedAt: Math.floor(Date.now() / 1000),
            code: first.response.code,
            message: first.response.message,
            attempts: 1,
            retried: false,
            actorUserId,
            sessionId,
          },
        })
      );
      return {
        ok: false,
        code: first.response.code,
        message: first.response.message,
        attempts: 1,
        retried: false,
      };
    }

    this.logger.warn({ filename }, 'network error calling /play; retrying once');
    writeEventLog(this.db, {
      level: 'warn',
      module: 'engine',
      event: 'agent.playRetry',
      data: { filename },
    });

    const second = await this.request<PlayData>('POST', '/play', requestBody);
    if (second.response.ok) {
      writeEventLog(this.db, {
        level: 'info',
        module: 'engine',
        event: 'agent.playRetrySucceeded',
        data: { filename },
      });
      return this.resultFromAck(second.response.data, {
        attempts: 2,
        retried: true,
        requestId,
        source,
        correlationId,
        causationId: opts?.telemetry?.causationId,
        moduleId: opts?.telemetry?.moduleId,
        filename,
        actorUserId,
        sessionId,
      });
    }

    emitEngineEvent(
      this.db,
      createEngineEvent({
        type: 'playback.failed',
        source,
        correlationId,
        ...(opts?.telemetry?.causationId ? { causationId: opts.telemetry.causationId } : {}),
        ...(opts?.telemetry?.moduleId ? { moduleId: opts.telemetry.moduleId } : {}),
        connectorId: 'agent-audio',
        payload: {
          requestId,
          filename,
          failedAt: Math.floor(Date.now() / 1000),
          code: second.response.code,
          message: second.response.message,
          attempts: 2,
          retried: true,
          actorUserId,
          sessionId,
        },
      })
    );
    writeEventLog(this.db, {
      level: 'error',
      module: 'engine',
      event: 'agent.playRetryFailed',
      data: {
        filename,
        code: second.response.code,
        message: second.response.message,
      },
    });
    return {
      ok: false,
      code: second.response.code,
      message: second.response.message,
      attempts: 2,
      retried: true,
    };
  }

  async stop(): Promise<void> {
    await this.request('POST', '/stop');
  }

  async test(
    filename: string,
    opts?: {
      telemetry?: PlaybackTelemetryMeta;
    }
  ): Promise<{
    ok: boolean;
    ack?: StartedPlaybackAck;
    code?: string;
    message?: string;
  }> {
    const requestId = randomUUID();
    const correlationId = opts?.telemetry?.correlationId ?? randomUUID();
    const source = opts?.telemetry?.source ?? eventSource('agent', 'agent.test');
    const actorUserId = opts?.telemetry?.actorUserId ?? null;
    const sessionId = opts?.telemetry?.sessionId ?? null;

    emitEngineEvent(
      this.db,
      createEngineEvent({
        type: 'playback.requested',
        source,
        correlationId,
        ...(opts?.telemetry?.causationId ? { causationId: opts.telemetry.causationId } : {}),
        ...(opts?.telemetry?.moduleId ? { moduleId: opts.telemetry.moduleId } : {}),
        connectorId: 'agent-audio',
        payload: {
          requestId,
          filename,
          mode: 'test' as const,
          requestedAt: Math.floor(Date.now() / 1000),
          actorUserId,
          sessionId,
        },
      })
    );

    const { response: r } = await this.request<TestData>('POST', '/test', {
      filename,
      telemetry: {
        source,
        correlationId,
        ...(opts?.telemetry?.causationId ? { causationId: opts.telemetry.causationId } : {}),
        ...(opts?.telemetry?.moduleId ? { moduleId: opts.telemetry.moduleId } : {}),
        actorUserId,
        sessionId,
      },
    });
    if (r.ok) {
      emitEngineEvent(
        this.db,
        createEngineEvent({
          type: 'playback.started',
          source,
          correlationId,
          ...(opts?.telemetry?.causationId ? { causationId: opts.telemetry.causationId } : {}),
          ...(opts?.telemetry?.moduleId ? { moduleId: opts.telemetry.moduleId } : {}),
          connectorId: 'agent-audio',
          payload: {
            requestId,
            playbackId: r.data.playbackId,
            filename,
            startedAt: r.data.startedAt,
            actorUserId,
            sessionId,
          },
        })
      );
      if (r.data.preemptedPlaybackId) {
        emitEngineEvent(
          this.db,
          createEngineEvent({
            type: 'playback.preempted',
            source,
            correlationId,
            ...(opts?.telemetry?.causationId ? { causationId: opts.telemetry.causationId } : {}),
            ...(opts?.telemetry?.moduleId ? { moduleId: opts.telemetry.moduleId } : {}),
            connectorId: 'agent-audio',
            payload: {
              requestId,
              playbackId: r.data.playbackId,
              preemptedPlaybackId: r.data.preemptedPlaybackId,
              filename,
              at: r.data.startedAt,
              actorUserId,
              sessionId,
            },
          })
        );
      }
      return { ok: true, ack: r.data };
    }

    emitEngineEvent(
      this.db,
      createEngineEvent({
        type: 'playback.failed',
        source,
        correlationId,
        ...(opts?.telemetry?.causationId ? { causationId: opts.telemetry.causationId } : {}),
        ...(opts?.telemetry?.moduleId ? { moduleId: opts.telemetry.moduleId } : {}),
        connectorId: 'agent-audio',
        payload: {
          requestId,
          filename,
          failedAt: Math.floor(Date.now() / 1000),
          code: r.code,
          message: r.message,
          actorUserId,
          sessionId,
        },
      })
    );
    return { ok: false, code: r.code, message: r.message };
  }

  private resultFromAck(
    ack: PlaybackAck,
    meta: {
      attempts: number;
      retried: boolean;
      requestId: string;
      source: PlaybackTelemetryMeta['source'];
      correlationId: string;
      causationId?: string;
      moduleId?: string;
      filename: string;
      actorUserId?: number | null;
      sessionId?: number | null;
    }
  ): {
    ok: boolean;
    ack: PlaybackAck;
    status: PlaybackAck['status'];
    playbackId?: string;
    reason?: 'cooldown' | 'invalid_request' | 'engine_busy' | 'unsupported';
    queuePosition?: number;
    queuedAt?: number;
    startedAt?: number;
    attempts: number;
    retried: boolean;
  } {
    if (ack.status === 'rejected') {
      emitEngineEvent(
        this.db,
        createEngineEvent({
          type: 'playback.failed',
          source: meta.source,
          correlationId: meta.correlationId,
          ...(meta.causationId ? { causationId: meta.causationId } : {}),
          ...(meta.moduleId ? { moduleId: meta.moduleId } : {}),
          connectorId: 'agent-audio',
          payload: {
            requestId: meta.requestId,
            filename: meta.filename,
            failedAt: Math.floor(Date.now() / 1000),
            reason: ack.reason,
            attempts: meta.attempts,
            retried: meta.retried,
            actorUserId: meta.actorUserId ?? null,
            sessionId: meta.sessionId ?? null,
          },
        })
      );
      return {
        ok: false,
        ack,
        status: ack.status,
        reason: ack.reason,
        attempts: meta.attempts,
        retried: meta.retried,
      };
    }

    if (ack.status === 'queued') {
      emitEngineEvent(
        this.db,
        createEngineEvent({
          type: 'playback.queued',
          source: meta.source,
          correlationId: meta.correlationId,
          ...(meta.causationId ? { causationId: meta.causationId } : {}),
          ...(meta.moduleId ? { moduleId: meta.moduleId } : {}),
          connectorId: 'agent-audio',
          payload: {
            requestId: meta.requestId,
            playbackId: ack.playbackId,
            filename: meta.filename,
            queuedAt: ack.queuedAt,
            queuePosition: ack.queuePosition,
            estimatedStartAfterMs: ack.estimatedStartAfterMs,
            actorUserId: meta.actorUserId ?? null,
            sessionId: meta.sessionId ?? null,
          },
        })
      );
      return {
        ok: true,
        ack,
        status: ack.status,
        playbackId: ack.playbackId,
        queuePosition: ack.queuePosition,
        queuedAt: ack.queuedAt,
        attempts: meta.attempts,
        retried: meta.retried,
      };
    }

    emitEngineEvent(
      this.db,
      createEngineEvent({
        type: 'playback.started',
        source: meta.source,
        correlationId: meta.correlationId,
        ...(meta.causationId ? { causationId: meta.causationId } : {}),
        ...(meta.moduleId ? { moduleId: meta.moduleId } : {}),
        connectorId: 'agent-audio',
        payload: {
          requestId: meta.requestId,
            playbackId: ack.playbackId,
            filename: meta.filename,
            startedAt: ack.startedAt,
            actorUserId: meta.actorUserId ?? null,
            sessionId: meta.sessionId ?? null,
          },
        })
      );
    return {
      ok: true,
      ack,
      status: ack.status,
      playbackId: ack.playbackId,
      startedAt: ack.startedAt,
      attempts: meta.attempts,
      retried: meta.retried,
    };
  }
}
