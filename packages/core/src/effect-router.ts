import { randomUUID } from 'node:crypto';
import {
  createEngineEvent,
  type EffectExecutionResult,
  type EffectIntent,
  type EffectTarget,
  type EngineEvent,
  type EngineEventSource,
  type EffectDispatchCommand,
} from '@sie/shared';
import type { Logger } from './logger.js';
import type { EffectDispatchOptions, EffectDispatcher } from './module.js';
import {
  isDispatchableConnectorStatus,
  type OutputConnector,
} from './connector.js';
import type { RuntimeStateStore } from './runtime-state.js';

type EffectConnectorMap = Partial<
  Record<EffectTarget, OutputConnector<EffectDispatchCommand, EffectExecutionResult>>
>;

export class EffectRouter implements EffectDispatcher {
  constructor(
    private readonly opts: {
      connectors: EffectConnectorMap;
      emitEvent: (event: EngineEvent) => void | Promise<void>;
      runtime: RuntimeStateStore;
      logger: Logger;
    }
  ) {}

  async dispatch(intent: EffectIntent, opts: EffectDispatchOptions): Promise<EffectExecutionResult> {
    const effectId = randomUUID();
    const correlationId = opts.correlationId ?? effectId;
    const occurredAt = new Date().toISOString();
    const command: EffectDispatchCommand = {
      effectId,
      requestedAt: occurredAt,
      correlationId,
      ...(opts.causationId ? { causationId: opts.causationId } : {}),
      source: opts.source,
      ...(opts.moduleId ? { moduleId: opts.moduleId } : {}),
      actorUserId: opts.actorUserId ?? null,
      sessionId: opts.sessionId ?? null,
      dryRun: opts.dryRun ?? false,
      intent,
    };

    this.opts.runtime.saveActiveEffect({
      id: effectId,
      moduleId: opts.moduleId ?? null,
      effectKind: intent.kind,
      status: 'requested',
      startedAt: occurredAt,
      expiresAt: opts.expiresAt ?? null,
      correlationId,
      payloadJson: JSON.stringify(intent.payload),
      updatedAt: occurredAt,
    });
    await this.emit('effect.requested', command, {
      status: 'accepted',
      connectorId: this.opts.connectors[intent.target]?.id,
      dryRun: command.dryRun,
      actorUserId: opts.actorUserId ?? null,
      sessionId: opts.sessionId ?? null,
    });

    const connector = this.opts.connectors[intent.target];
    if (!connector) {
      const result = this.failResult(effectId, `missing:${intent.target}`, 'No connector registered');
      this.finishEffect(command, result);
      return result;
    }

    if (command.dryRun) {
      const result: EffectExecutionResult = {
        effectId,
        status: 'dry_run',
        connectorId: connector.id,
        startedAt: occurredAt,
        completedAt: occurredAt,
        durationMs: 0,
        message: 'dry run - connector execution skipped',
      };
      this.finishEffect(command, result);
      return result;
    }

    const health = connector.getHealth();
    if (!isDispatchableConnectorStatus(health.status)) {
      const result: EffectExecutionResult = {
        effectId,
        status: 'skipped',
        connectorId: connector.id,
        startedAt: occurredAt,
        completedAt: new Date().toISOString(),
        durationMs: 0,
        message: `connector unhealthy: ${health.status}`,
        details: health.details,
      };
      this.finishEffect(command, result);
      return result;
    }

    await this.emit('effect.dispatched', command, {
      status: 'accepted',
      connectorId: connector.id,
      dryRun: false,
      actorUserId: opts.actorUserId ?? null,
      sessionId: opts.sessionId ?? null,
    });

    try {
      const result = await connector.execute(command);
      this.finishEffect(command, result);
      return result;
    } catch (err) {
      const result = this.failResult(
        effectId,
        connector.id,
        (err as Error).message,
        { errorName: (err as Error).name }
      );
      this.finishEffect(command, result);
      return result;
    }
  }

  private failResult(
    effectId: string,
    connectorId: string,
    message: string,
    details?: Record<string, unknown>
  ): EffectExecutionResult {
    const now = new Date().toISOString();
    return {
      effectId,
      status: 'failed',
      connectorId,
      startedAt: now,
      completedAt: now,
      durationMs: 0,
      message,
      details,
    };
  }

  private finishEffect(command: EffectDispatchCommand, result: EffectExecutionResult): void {
    const completedAt = result.completedAt ?? new Date().toISOString();
    this.opts.runtime.updateActiveEffectStatus(command.effectId, result.status, {
      completedAt,
      detailsJson: result.details ? JSON.stringify(result.details) : null,
      updatedAt: completedAt,
    });
    if (result.status === 'failed' || result.status === 'timed_out') {
      void this.emit('effect.failed', command, result);
      return;
    }
    if (result.status === 'skipped' || result.status === 'dry_run') {
      void this.emit('effect.skipped', command, result);
      return;
    }
    void this.emit('effect.completed', command, result);
  }

  private async emit(
    type:
      | 'effect.requested'
      | 'effect.dispatched'
      | 'effect.completed'
      | 'effect.failed'
      | 'effect.skipped',
    command: EffectDispatchCommand,
    result:
      | EffectExecutionResult
      | {
          status: EffectExecutionResult['status'];
          connectorId?: string;
          dryRun?: boolean;
          actorUserId?: number | null;
          sessionId?: number | null;
        }
  ): Promise<void> {
    const envelope = createEngineEvent({
      type,
      source: command.source,
      correlationId: command.correlationId,
      ...(command.causationId ? { causationId: command.causationId } : {}),
      ...(command.moduleId ? { moduleId: command.moduleId } : {}),
      connectorId: result.connectorId,
      payload: {
        effectId: command.effectId,
        effectKind: command.intent.kind,
        target: command.intent.target,
        status: result.status,
        connectorId: result.connectorId,
        dryRun: 'dryRun' in result ? result.dryRun : command.dryRun,
        durationMs: 'durationMs' in result ? result.durationMs : undefined,
        message: 'message' in result ? result.message : undefined,
        details: 'details' in result ? result.details : undefined,
        actorUserId: 'actorUserId' in result ? result.actorUserId : command.actorUserId,
        sessionId: 'sessionId' in result ? result.sessionId : undefined,
      },
    });
    await this.opts.emitEvent(envelope);
  }
}
