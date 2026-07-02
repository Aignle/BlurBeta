import { randomUUID } from 'node:crypto';
import type {
  EffectExecutionStatus,
  EffectIntent,
  EffectTarget,
} from './effects.js';
import type {
  IntakeViewerFollowEvent,
  IntakeViewerGiftEvent,
  IntakeViewerLikeEvent,
  IntakeViewerMessageEvent,
  IntakeViewerShareEvent,
  IntakeViewerSubscribeEvent,
} from './intake-events.js';

export const ENGINE_EVENT_SECRET_HEADER = 'x-engine-event-secret';
export const ENGINE_EVENT_SCHEMA_VERSION = 1;

export type EngineEventSourceKind =
  | 'twitch'
  | 'tiktok'
  | 'operator'
  | 'module'
  | 'connector'
  | 'system'
  | 'agent';

export type EngineEventSource = {
  kind: EngineEventSourceKind;
  id?: string;
};

export type EngineEventEnvelope<TType extends string, TPayload> = {
  id: string;
  type: TType;
  schemaVersion: number;
  occurredAt: string;
  source: EngineEventSource;
  correlationId: string;
  causationId?: string;
  moduleId?: string;
  connectorId?: string;
  payload: TPayload;
};

export interface EventActorContext {
  actorUserId?: number | null;
  sessionId?: number | null;
}

export type PlaybackEventSource = EngineEventSource;

export interface IntakeReceivedPayload {
  intakeType: string;
  upstreamEventId?: string;
  duplicate?: boolean;
  sourceMode?: string;
  details?: Record<string, unknown>;
}

export interface IntakeIgnoredPayload {
  intakeType: string;
  sourceEventId?: string;
  sourceMode?: string;
  reason: string;
  viewer?: {
    platform: string;
    platformUserId?: string;
    displayName?: string;
    username?: string;
  };
  details?: Record<string, unknown>;
}

export interface ConnectorStatusPayload {
  status: 'starting' | 'healthy' | 'degraded' | 'disconnected' | 'failed' | 'stopped';
  message?: string;
  details?: Record<string, unknown>;
}

export interface ConnectorCompatibilityPayload {
  compatible: boolean;
  expectedProtocolVersion: number;
  actualProtocolVersion?: number;
  expectedCallbackSchemaVersion: number;
  actualCallbackSchemaVersion?: number;
  supportedPlaybackAckStates?: string[];
  message?: string;
}

export interface ModuleLifecyclePayload extends EventActorContext {
  action: string;
  status: 'requested' | 'applied' | 'failed';
  details?: Record<string, unknown>;
}

export interface CurseLifecyclePayload {
  curseId: string;
  curseType: string;
  status: string;
  label?: string;
  sourceEventId?: string;
  viewer?: {
    platform: string;
    platformUserId?: string;
    displayName?: string;
    username?: string;
  };
  reason?: string;
  expiresAt?: string | null;
  details?: Record<string, unknown>;
}

export interface ClarityChangedPayload extends EventActorContext {
  score: number;
  previousScore: number;
  delta: number;
  reason?: string;
  sourceEventId?: string;
  viewer?: {
    platform: string;
    platformUserId?: string;
    displayName?: string;
    username?: string;
  };
  details?: Record<string, unknown>;
}

export interface EffectLifecyclePayload extends EventActorContext {
  effectId: string;
  effectKind: EffectIntent['kind'];
  target: EffectTarget;
  status: EffectExecutionStatus;
  connectorId?: string;
  dryRun?: boolean;
  durationMs?: number;
  message?: string;
  details?: Record<string, unknown>;
}

export interface PlaybackRequestedPayload extends EventActorContext {
  requestId: string;
  filename: string;
  mode: 'play' | 'test';
  requestedAt?: number;
}

export interface PlaybackQueuedPayload extends EventActorContext {
  requestId: string;
  playbackId: string;
  filename: string;
  queuedAt?: number;
  queuePosition: number;
  estimatedStartAfterMs?: number;
}

export interface PlaybackStartedPayload extends EventActorContext {
  requestId: string;
  playbackId: string;
  filename: string;
  startedAt?: number;
}

export interface PlaybackPreemptedPayload extends EventActorContext {
  requestId: string;
  playbackId: string;
  preemptedPlaybackId: string;
  filename: string;
  at?: number;
}

export interface PlaybackCompletedPayload extends EventActorContext {
  playbackId: string;
  filename: string;
  completedAt?: number;
}

export interface PlaybackFailedPayload extends EventActorContext {
  requestId: string;
  filename: string;
  playbackId?: string;
  failedAt?: number;
  code?: string;
  reason?: 'cooldown' | 'invalid_request' | 'engine_busy' | 'unsupported';
  message?: string;
  attempts?: number;
  retried?: boolean;
}

export interface OperatorActionPayload extends EventActorContext {
  action: string;
  outcome: 'requested' | 'completed' | 'failed';
  details?: Record<string, unknown>;
}

export interface SystemRecoveredPayload {
  clearedExpiredCooldowns: number;
  clearedExpiredIdempotencyKeys: number;
  expiredActiveCurses: number;
  markedStaleEffects: number;
  safeResetTargets: string[];
}

export type IntakeReceivedEvent = EngineEventEnvelope<'intake.received', IntakeReceivedPayload>;
export type IntakeIgnoredEvent = EngineEventEnvelope<'intake.ignored', IntakeIgnoredPayload>;
export type ConnectorStatusEvent = EngineEventEnvelope<'connector.status', ConnectorStatusPayload>;
export type ConnectorCompatibilityEvent = EngineEventEnvelope<
  'connector.compatibility',
  ConnectorCompatibilityPayload
>;
export type ModuleLifecycleEvent = EngineEventEnvelope<'module.lifecycle', ModuleLifecyclePayload>;
export type CurseLifecycleEvent = EngineEventEnvelope<'curse.lifecycle', CurseLifecyclePayload>;
export type CurseRequestedEvent = EngineEventEnvelope<'curse.requested', CurseLifecyclePayload>;
export type CurseRejectedEvent = EngineEventEnvelope<'curse.rejected', CurseLifecyclePayload>;
export type CurseAppliedEvent = EngineEventEnvelope<'curse.applied', CurseLifecyclePayload>;
export type CurseExtendedEvent = EngineEventEnvelope<'curse.extended', CurseLifecyclePayload>;
export type CurseClearedEvent = EngineEventEnvelope<'curse.cleared', CurseLifecyclePayload>;
export type CurseExpiredEvent = EngineEventEnvelope<'curse.expired', CurseLifecyclePayload>;
export type CurseFailedEvent = EngineEventEnvelope<'curse.failed', CurseLifecyclePayload>;
export type ClarityChangedEvent = EngineEventEnvelope<'clarity.changed', ClarityChangedPayload>;
export type ClaritySpendRequestedEvent = EngineEventEnvelope<
  'clarity.spend.requested',
  ClarityChangedPayload
>;
export type ClaritySpendAppliedEvent = EngineEventEnvelope<
  'clarity.spend.applied',
  ClarityChangedPayload
>;
export type EffectRequestedEvent = EngineEventEnvelope<'effect.requested', EffectLifecyclePayload>;
export type EffectDispatchedEvent = EngineEventEnvelope<'effect.dispatched', EffectLifecyclePayload>;
export type EffectCompletedEvent = EngineEventEnvelope<'effect.completed', EffectLifecyclePayload>;
export type EffectFailedEvent = EngineEventEnvelope<'effect.failed', EffectLifecyclePayload>;
export type EffectSkippedEvent = EngineEventEnvelope<'effect.skipped', EffectLifecyclePayload>;
export type PlaybackRequestedEvent = EngineEventEnvelope<
  'playback.requested',
  PlaybackRequestedPayload
>;
export type PlaybackQueuedEvent = EngineEventEnvelope<'playback.queued', PlaybackQueuedPayload>;
export type PlaybackStartedEvent = EngineEventEnvelope<'playback.started', PlaybackStartedPayload>;
export type PlaybackPreemptedEvent = EngineEventEnvelope<
  'playback.preempted',
  PlaybackPreemptedPayload
>;
export type PlaybackCompletedEvent = EngineEventEnvelope<
  'playback.completed',
  PlaybackCompletedPayload
>;
export type PlaybackFailedEvent = EngineEventEnvelope<'playback.failed', PlaybackFailedPayload>;
export type OperatorActionEvent = EngineEventEnvelope<'operator.action', OperatorActionPayload>;
export type SystemRecoveredEvent = EngineEventEnvelope<'system.recovered', SystemRecoveredPayload>;

export type EngineEvent =
  | IntakeReceivedEvent
  | IntakeIgnoredEvent
  | IntakeViewerGiftEvent
  | IntakeViewerMessageEvent
  | IntakeViewerFollowEvent
  | IntakeViewerLikeEvent
  | IntakeViewerSubscribeEvent
  | IntakeViewerShareEvent
  | ConnectorStatusEvent
  | ConnectorCompatibilityEvent
  | ModuleLifecycleEvent
  | CurseLifecycleEvent
  | CurseRequestedEvent
  | CurseRejectedEvent
  | CurseAppliedEvent
  | CurseExtendedEvent
  | CurseClearedEvent
  | CurseExpiredEvent
  | CurseFailedEvent
  | ClarityChangedEvent
  | ClaritySpendRequestedEvent
  | ClaritySpendAppliedEvent
  | EffectRequestedEvent
  | EffectDispatchedEvent
  | EffectCompletedEvent
  | EffectFailedEvent
  | EffectSkippedEvent
  | PlaybackRequestedEvent
  | PlaybackQueuedEvent
  | PlaybackStartedEvent
  | PlaybackPreemptedEvent
  | PlaybackCompletedEvent
  | PlaybackFailedEvent
  | OperatorActionEvent
  | SystemRecoveredEvent;

export type EngineEventInput<TType extends string, TPayload> = {
  type: TType;
  source: EngineEventSource;
  correlationId: string;
  payload: TPayload;
  id?: string;
  schemaVersion?: number;
  occurredAt?: string;
  causationId?: string;
  moduleId?: string;
  connectorId?: string;
};

export function createEngineEvent<TType extends string, TPayload>(
  input: EngineEventInput<TType, TPayload>
): EngineEventEnvelope<TType, TPayload> {
  return {
    id: input.id ?? randomUUID(),
    type: input.type,
    schemaVersion: input.schemaVersion ?? ENGINE_EVENT_SCHEMA_VERSION,
    occurredAt: input.occurredAt ?? new Date().toISOString(),
    source: input.source,
    correlationId: input.correlationId,
    ...(input.causationId ? { causationId: input.causationId } : {}),
    ...(input.moduleId ? { moduleId: input.moduleId } : {}),
    ...(input.connectorId ? { connectorId: input.connectorId } : {}),
    payload: input.payload,
  };
}

export function eventSource(kind: EngineEventSourceKind, id?: string): EngineEventSource {
  return id ? { kind, id } : { kind };
}
