import { randomUUID } from 'node:crypto';
import type { ViewerIdentity } from '@sie/shared';
import type { ActiveCurse, ClarityState, CurseType } from './types.js';

export function createActiveCurse(input: {
  curseType: CurseType;
  label: string;
  durationMs: number;
  correlationId: string;
  sourceEventId: string;
  viewer?: ViewerIdentity;
  metadata?: Record<string, unknown>;
  now?: Date;
}): ActiveCurse {
  const now = input.now ?? new Date();
  return {
    id: randomUUID(),
    curseType: input.curseType,
    label: input.label,
    status: 'applied',
    startedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + input.durationMs).toISOString(),
    correlationId: input.correlationId,
    sourceEventId: input.sourceEventId,
    viewer: input.viewer,
    metadata: input.metadata ?? {},
  };
}

export function extendActiveCurse(
  curse: ActiveCurse,
  durationMs: number,
  now: Date
): ActiveCurse {
  return {
    ...curse,
    status: 'extended',
    expiresAt: new Date(now.getTime() + durationMs).toISOString(),
    metadata: {
      ...(curse.metadata ?? {}),
      extendedAt: now.toISOString(),
    },
  };
}

export function completeCurse(
  curse: ActiveCurse,
  status: 'cleared' | 'expired' | 'failed',
  now: Date,
  metadata?: Record<string, unknown>
): ActiveCurse {
  return {
    ...curse,
    status,
    expiresAt: now.toISOString(),
    metadata: {
      ...(curse.metadata ?? {}),
      ...(metadata ?? {}),
    },
  };
}

export function adjustClarityState(
  current: ClarityState,
  delta: number,
  now: Date,
  reason: string
): ClarityState {
  return {
    score: Math.max(0, current.score + delta),
    updatedAt: now.toISOString(),
    reason,
  };
}
