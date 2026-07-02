import {
  AGENT_CALLBACK_EVENT_SCHEMA_VERSION,
  AGENT_PROTOCOL_VERSION,
  AGENT_SUPPORTED_PLAYBACK_ACK_STATES,
  type EffectDispatchCommand,
  type EffectExecutionResult,
} from '@sie/shared';
import type { AgentClient, OutputConnector } from '@sie/core';
import { ManagedConnector } from '../base.js';

export interface AgentAudioConnectorConfig {
  liveMode: boolean;
}

export class AgentAudioOutputConnector
  extends ManagedConnector
  implements OutputConnector<EffectDispatchCommand, EffectExecutionResult>
{
  readonly kind = 'output' as const;
  private compatibility:
    | {
      compatible: boolean;
      version?: string;
      protocolVersion?: number;
      callbackEventSchemaVersion?: number;
      supportedPlaybackAckStates?: readonly string[];
      legacyPingShape?: boolean;
      authAccepted?: boolean;
      message?: string;
    }
    | null = null;

  constructor(
    private readonly client: AgentClient,
    private readonly cfg: AgentAudioConnectorConfig,
    onHealthChange?: (health: ReturnType<ManagedConnector['getHealth']>) => void
  ) {
    super('agent-audio', 'output', onHealthChange);
  }

  async start(): Promise<void> {
    this.setHealth('starting', 'probing agent audio connector');
    const info = await this.client.pingInfo();
    if (!info) {
      this.compatibility = {
        compatible: false,
        message: 'agent unreachable',
      };
      this.setHealth('disconnected', 'agent unreachable');
      if (this.cfg.liveMode) {
        throw new Error('Agent connector unreachable in live mode');
      }
      return;
    }

    const supportedStates = new Set(info.supportedPlaybackAckStates);
    const missingState = AGENT_SUPPORTED_PLAYBACK_ACK_STATES.find(
      (state) => !supportedStates.has(state)
    );
    const compatible =
      info.protocolVersion === AGENT_PROTOCOL_VERSION &&
      info.callbackEventSchemaVersion === AGENT_CALLBACK_EVENT_SCHEMA_VERSION &&
      !missingState;
    this.compatibility = {
      compatible,
      version: info.version,
      protocolVersion: info.protocolVersion,
      callbackEventSchemaVersion: info.callbackEventSchemaVersion,
      supportedPlaybackAckStates: info.supportedPlaybackAckStates,
      legacyPingShape: info.legacyShape === true,
      authAccepted: info.authAccepted,
      message: compatible
        ? 'compatible'
        : info.legacyShape
          ? 'legacy /ping response shape'
        : missingState
          ? `missing playback ack state: ${missingState}`
          : 'protocol mismatch',
    };

    if (!compatible) {
      this.setHealth('failed', 'agent compatibility mismatch', {
        ...this.compatibility,
      });
      if (this.cfg.liveMode) {
        throw new Error('Agent connector incompatible in live mode');
      }
      return;
    }

    const status = await this.client.status();
    const audioCommandAvailable = status?.audioCommandAvailable !== false;
    this.setHealth(
      audioCommandAvailable ? 'healthy' : 'degraded',
      audioCommandAvailable
        ? 'agent audio ready'
        : 'agent reachable but configured audio command is unavailable',
      {
      compatible: true,
      version: info.version,
      queueLength: status?.queueLength ?? 0,
      cooldownRemainingSeconds: status?.cooldownRemainingSeconds ?? 0,
      protocolVersion: info.protocolVersion,
      callbackEventSchemaVersion: info.callbackEventSchemaVersion,
      audioCommand: status?.audioCommand,
      audioCommandBinary: status?.audioCommandBinary,
      audioCommandAvailable,
      audioCommandPath: status?.audioCommandPath ?? null,
      audioCommandMessage: status?.audioCommandMessage,
      legacyPingShape: info.legacyShape === true,
      liveReady: audioCommandAvailable,
      stubbed: false,
      }
    );
  }

  async stop(): Promise<void> {
    this.setHealth('stopped', 'agent audio connector stopped');
  }

  async execute(command: EffectDispatchCommand): Promise<EffectExecutionResult> {
    const now = new Date().toISOString();
    if (command.intent.kind === 'audio.stop') {
      await this.client.stop();
      return {
        effectId: command.effectId,
        status: 'completed',
        connectorId: this.id,
        startedAt: now,
        completedAt: now,
        durationMs: 0,
        message: 'agent stop requested',
      };
    }

    if (command.intent.kind !== 'audio.play') {
      return {
        effectId: command.effectId,
        status: 'failed',
        connectorId: this.id,
        startedAt: now,
        completedAt: now,
        durationMs: 0,
        message: `unsupported agent effect: ${command.intent.kind}`,
      };
    }

    const telemetry = {
      source: command.source,
      correlationId: command.correlationId,
      causationId: command.effectId,
      ...(command.moduleId ? { moduleId: command.moduleId } : {}),
      actorUserId: command.actorUserId ?? null,
      sessionId: command.sessionId ?? null,
    };

    if (command.intent.payload.mode === 'normal') {
      const result = await this.client.play(command.intent.payload.filename, { telemetry });
      if (!result.ok) {
        return {
          effectId: command.effectId,
          status: 'failed',
          connectorId: this.id,
          startedAt: now,
          completedAt: new Date().toISOString(),
          durationMs: 0,
          message: result.message ?? 'agent play failed',
          details: {
            code: result.code,
            reason: result.reason,
            attempts: result.attempts,
            retried: result.retried,
          },
        };
      }
      if (result.status === 'queued') {
        return {
          effectId: command.effectId,
          status: 'accepted',
          connectorId: this.id,
          startedAt: now,
          completedAt: new Date().toISOString(),
          durationMs: 0,
          message: 'audio queued',
          details: {
            playbackId: result.playbackId,
            queuePosition: result.queuePosition,
            queuedAt: result.queuedAt,
            attempts: result.attempts,
            retried: result.retried,
          },
        };
      }
      return {
        effectId: command.effectId,
        status: 'started',
        connectorId: this.id,
        startedAt: new Date(
          (result.startedAt ?? Math.floor(Date.now() / 1000)) * 1000
        ).toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: 0,
        message: 'audio started',
        details: {
          playbackId: result.playbackId,
          startedAt: result.startedAt,
          attempts: result.attempts,
          retried: result.retried,
        },
      };
    }

    const result = await this.client.test(command.intent.payload.filename, { telemetry });
    if (!result.ok || !result.ack) {
      return {
        effectId: command.effectId,
        status: 'failed',
        connectorId: this.id,
        startedAt: now,
        completedAt: new Date().toISOString(),
        durationMs: 0,
        message: result.message ?? 'agent test failed',
        details: {
          mode: command.intent.payload.mode,
          code: result.code,
        },
      };
    }
    return {
      effectId: command.effectId,
      status: 'started',
      connectorId: this.id,
      startedAt: new Date(result.ack.startedAt * 1000).toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: 0,
      message: 'audio preempt started',
      details: {
        mode: command.intent.payload.mode,
        playbackId: result.ack.playbackId,
        preemptedPlaybackId: result.ack.preemptedPlaybackId,
      },
    };
  }

  getCompatibility() {
    return this.compatibility;
  }
}
