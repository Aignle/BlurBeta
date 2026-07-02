import { randomUUID } from 'node:crypto';
import {
  createEngineEvent,
  eventSource,
  type EffectExecutionResult,
  type EffectIntent,
  type EngineEvent,
} from '@sie/shared';
import type { EffectDispatcher, Logger, RuntimeStateStore } from '@sie/core';

const RESET_INTENTS: readonly EffectIntent[] = [
  { kind: 'overlay.clear', target: 'overlay', payload: {} },
  { kind: 'obs.reset', target: 'obs', payload: {} },
  { kind: 'audio.stop', target: 'agent', payload: {} },
];

const SERIAL_RESET_INTENT: EffectIntent = {
  kind: 'serial.reset',
  target: 'arduino',
  payload: {},
};

export interface SafeResetExecution {
  target: EffectIntent['target'];
  kind: EffectIntent['kind'];
  status: EffectExecutionResult['status'];
  connectorId: string;
  message?: string;
  details?: Record<string, unknown>;
}

interface SafeResetSummary {
  resetTargets: string[];
  resetResults: SafeResetExecution[];
}

export async function runStartupRecovery(opts: {
  runtime: RuntimeStateStore;
  effects: EffectDispatcher;
  emitEvent: (event: EngineEvent) => void | Promise<void>;
  logger: Logger;
  includeSerialStartupReset?: boolean;
}): Promise<{
  clearedExpiredCooldowns: number;
  clearedExpiredIdempotencyKeys: number;
  expiredActiveCurses: number;
  markedStaleEffects: number;
  safeResetTargets: string[];
}> {
  const nowIso = new Date().toISOString();
  const correlationId = randomUUID();
  const clearedExpiredCooldowns = opts.runtime.clearExpiredCooldowns(nowIso);
  const clearedExpiredIdempotencyKeys = opts.runtime.clearExpiredIdempotencyKeys(nowIso);
  const markedStaleEffects = opts.runtime.markStaleActiveEffects(
    nowIso,
    'failed',
    'startup recovery marked stale active effect'
  );
  const expiredActiveCurses = opts.runtime.expireActiveCurses(nowIso, 'expired');
  const resetSummary = await dispatchSafeResets(opts.effects, opts.logger, {
    source: eventSource('system', 'startup.recovery'),
    moduleId: 'engine',
    correlationId,
  }, [
    ...RESET_INTENTS,
    ...(opts.includeSerialStartupReset ? [SERIAL_RESET_INTENT] : []),
  ]);

  const event = createEngineEvent({
    type: 'system.recovered',
    source: eventSource('system', 'startup.recovery'),
    correlationId,
    moduleId: 'engine',
    payload: {
      clearedExpiredCooldowns,
      clearedExpiredIdempotencyKeys,
      expiredActiveCurses,
      markedStaleEffects,
      safeResetTargets: resetSummary.resetTargets,
      safeResetResults: resetSummary.resetResults,
    },
  });
  await opts.emitEvent(event);
  return {
    clearedExpiredCooldowns,
    clearedExpiredIdempotencyKeys,
    expiredActiveCurses,
    markedStaleEffects,
    safeResetTargets: resetSummary.resetTargets,
  };
}

export async function runPanicReset(opts: {
  runtime: RuntimeStateStore;
  effects: EffectDispatcher;
  emitEvent: (event: EngineEvent) => void | Promise<void>;
  actorUserId?: number | null;
  logger: Logger;
  clearActiveCurses?: (meta: {
    source: ReturnType<typeof eventSource>;
    correlationId: string;
    actorUserId?: number | null;
  }) => Promise<{ cleared: number }>;
}): Promise<{
  correlationId: string;
  expiredActiveCurses: number;
  resetTargets: string[];
  resetResults: SafeResetExecution[];
  failures: SafeResetExecution[];
}> {
  const correlationId = randomUUID();
  const source = eventSource('operator', 'panic.reset');
  const nowIso = new Date().toISOString();
  const cleared =
    (await opts.clearActiveCurses?.({
      source,
      correlationId,
      actorUserId: opts.actorUserId ?? null,
    })) ?? null;
  const expiredActiveCurses =
    cleared?.cleared ?? opts.runtime.expireActiveCurses(nowIso, 'cleared');
  const resetSummary = await dispatchSafeResets(opts.effects, opts.logger, {
    source,
    moduleId: 'engine',
    actorUserId: opts.actorUserId ?? null,
    correlationId,
  }, [
    ...RESET_INTENTS,
    SERIAL_RESET_INTENT,
  ]);
  const failures = resetSummary.resetResults.filter(
    (result) => result.status === 'failed' || result.status === 'timed_out'
  );

  await opts.emitEvent(
    createEngineEvent({
      type: 'operator.action',
      source,
      correlationId,
      moduleId: 'engine',
      payload: {
        action: 'panic.reset',
        outcome: failures.length > 0 ? ('failed' as const) : ('completed' as const),
        actorUserId: opts.actorUserId ?? null,
        details: {
          expiredActiveCurses,
          resetTargets: resetSummary.resetTargets,
          resetResults: resetSummary.resetResults,
        },
      },
    })
  );
  return {
    correlationId,
    expiredActiveCurses,
    resetTargets: resetSummary.resetTargets,
    resetResults: resetSummary.resetResults,
    failures,
  };
}

async function dispatchSafeResets(
  effects: EffectDispatcher,
  logger: Logger,
  meta: {
    source: ReturnType<typeof eventSource>;
    moduleId: string;
    actorUserId?: number | null;
    correlationId?: string;
  },
  intents: readonly EffectIntent[]
): Promise<SafeResetSummary> {
  const resetTargets: string[] = [];
  const resetResults: SafeResetExecution[] = [];
  for (const intent of intents) {
    const result = await effects.dispatch(intent, {
      source: meta.source,
      moduleId: meta.moduleId,
      actorUserId: meta.actorUserId ?? null,
      correlationId: meta.correlationId ?? randomUUID(),
    });
    resetResults.push({
      target: intent.target,
      kind: intent.kind,
      status: result.status,
      connectorId: result.connectorId,
      ...(result.message ? { message: result.message } : {}),
      ...(result.details ? { details: result.details } : {}),
    });
    if (result.status !== 'failed' && result.status !== 'timed_out') {
      resetTargets.push(intent.target);
    } else {
      logger.warn(
        { target: intent.target, message: result.message },
        'safe reset effect failed'
      );
    }
  }
  return {
    resetTargets,
    resetResults,
  };
}
