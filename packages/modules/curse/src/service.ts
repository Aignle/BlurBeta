import { randomUUID } from 'node:crypto';
import { emitEngineEvent, type ModuleContext } from '@sie/core';
import {
  createEngineEvent,
  eventSource,
  type EngineEvent,
  type EffectExecutionResult,
  type EngineEventSource,
  type IntakeViewerFollowEvent,
  type IntakeViewerGiftEvent,
  type IntakeViewerMessageEvent,
  type IntakeViewerLikeEvent,
  type ViewerIdentity,
} from '@sie/shared';
import { buildApplyEffects, buildClearEffects } from './effects.js';
import {
  applyCooldowns,
  findCooldownBlocks,
  viewerCooldownKey,
  typeCooldownKey,
  globalCooldownKey,
} from './cooldowns.js';
import { CURSE_MODULE_ID, DEFAULT_TEST_VIEWER } from './fixtures.js';
import {
  activeCurseToRecord,
  defaultCurseModuleState,
  loadLiveTikTokGateState,
  loadCurseModuleState,
  recordToActiveCurse,
  saveCurseModuleState,
} from './persistence.js';
import { computeFollowDelta, computeLikeSpend, matchGiftCurse, matchMessageCurse } from './rules.js';
import { adjustClarityState, completeCurse, createActiveCurse, extendActiveCurse } from './state-machine.js';
import type {
  ActiveCurse,
  ClarityState,
  CurseApplyRequest,
  CurseModuleConfig,
  CurseModuleDiagnostics,
  CurseModuleState,
  CurseLiveTikTokGateStatus,
  CurseStateSnapshot,
  CurseStatus,
  CurseType,
} from './types.js';
import { readCurseModuleConfigFromEnv, validateCurseModuleConfig } from './types.js';

type CurseLifecycleEventType =
  | 'curse.requested'
  | 'curse.rejected'
  | 'curse.applied'
  | 'curse.extended'
  | 'curse.cleared'
  | 'curse.expired'
  | 'curse.failed';

type ClarityEventType =
  | 'clarity.changed'
  | 'clarity.spend.requested'
  | 'clarity.spend.applied';

interface CurseActionMeta {
  source: EngineEventSource;
  correlationId: string;
  causationId?: string;
  actorUserId?: number | null;
  sessionId?: number | null;
}

interface CurseRequest {
  curseType: CurseType;
  label: string;
  durationMs: number;
  sourceEventId: string;
  viewer?: ViewerIdentity;
  metadata?: Record<string, unknown>;
  ignoreCooldowns?: boolean;
}

interface CurseDispatchResult {
  status: 'applied' | 'extended' | 'rejected';
  curse?: ActiveCurse;
  reason?: string;
  effectResults: EffectExecutionResult[];
}

export class CurseService {
  private readonly cfg: CurseModuleConfig;
  private readonly configErrors: string[];
  private state: CurseModuleState;
  private readonly expiryTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly ctx: ModuleContext,
    cfg: CurseModuleConfig = readCurseModuleConfigFromEnv()
  ) {
    this.cfg = cfg;
    this.configErrors = validateCurseModuleConfig(cfg);
    this.state = loadCurseModuleState(ctx.settings, new Date().toISOString());
    this.restoreActiveCurseTimers();
  }

  shutdown(): void {
    for (const timer of this.expiryTimers.values()) {
      clearTimeout(timer);
    }
    this.expiryTimers.clear();
  }

  getDiagnostics(): CurseModuleDiagnostics {
    const liveTikTokGate = this.getLiveTikTokGateStatus();
    return {
      enabled: this.cfg.enabled,
      configValid: this.configErrors.length === 0,
      configErrors: [...this.configErrors],
      configuredOutputs: {
        overlay: this.cfg.outputs.overlayEnabled,
        obs: this.cfg.outputs.obsEnabled,
        serial: this.cfg.outputs.serialEnabled,
        audio: this.cfg.outputs.audioEnabled,
      },
      clarityScore: this.state.clarity.score,
      activeCurseCount: this.listModuleActiveCurses().length,
      cooldowns: {
        globalMs: this.cfg.globalCooldownMs,
        viewerMs: this.cfg.viewerCooldownMs,
        typeMs: this.cfg.typeCooldownMs,
      },
      liveTikTokGate,
    };
  }

  getState(): CurseStateSnapshot {
    const activeCurses = this.listModuleActiveCurses();
    const cooldownsActive = this.ctx.runtime
      .listCooldowns(new Date().toISOString())
      .filter((record) => record.key.startsWith('curse:'))
      .map((record) => ({
        key: record.key,
        scope: record.scope,
        expiresAt: record.expiresAt,
        reason: record.reason,
        metadata: safeParseJson(record.metadataJson),
      }));
    const recentEvents = this.ctx.db
      .prepare<[number], { event: string; data_json: string | null }>(
        `SELECT event, data_json
           FROM event_logs
          WHERE module = 'curse'
          ORDER BY id DESC
          LIMIT ?`
      )
      .all(25)
      .map((row) => ({
        event: row.event,
        ...(row.data_json ? { envelope: safeParseJson(row.data_json) } : {}),
      }));

    return {
      ...this.getDiagnostics(),
      clarity: { ...this.state.clarity },
      likeAccumulator: this.state.likeAccumulator,
      activeCurses,
      cooldownsActive,
      recentEvents,
      outputDependencies: Object.fromEntries(
        this.ctx.runtime
          .getConnectorHealth()
          .map((connector) => [connector.connectorId, connector])
      ),
    };
  }

  async onGift(event: IntakeViewerGiftEvent): Promise<void> {
    if (!this.cfg.enabled) return;
    if (!(await this.shouldProcessIntakeEvent(event))) return;
    const match = matchGiftCurse(event, this.cfg);
    if (!match) return;
    await this.applyCurseRequest(match, {
      source: event.source,
      correlationId: event.correlationId,
      causationId: event.id,
      actorUserId: event.payload.actorUserId ?? null,
      sessionId: event.payload.sessionId ?? null,
    });
  }

  async onMessage(event: IntakeViewerMessageEvent): Promise<void> {
    if (!this.cfg.enabled) return;
    if (!(await this.shouldProcessIntakeEvent(event))) return;
    const match = matchMessageCurse(event, this.cfg);
    if (!match) return;
    await this.applyCurseRequest(match, {
      source: event.source,
      correlationId: event.correlationId,
      causationId: event.id,
      actorUserId: event.payload.actorUserId ?? null,
      sessionId: event.payload.sessionId ?? null,
    });
  }

  async onLike(event: IntakeViewerLikeEvent): Promise<void> {
    if (!this.cfg.enabled) return;
    if (!(await this.shouldProcessIntakeEvent(event))) return;
    const now = new Date();
    const spend = computeLikeSpend(
      this.state.likeAccumulator,
      event.payload.like.count,
      this.cfg.likesPerClarityPoint
    );
    if (spend.spendDelta <= 0) {
      this.state = {
        ...this.state,
        likeAccumulator: spend.nextAccumulator,
      };
      this.persistState();
      return;
    }

    const previous = this.state.clarity.score;
    const requested = adjustClarityState(
      this.state.clarity,
      -spend.spendDelta,
      now,
      'likes threshold reached'
    );
    const meta: CurseActionMeta = {
      source: event.source,
      correlationId: event.correlationId,
      causationId: event.id,
      actorUserId: event.payload.actorUserId ?? null,
      sessionId: event.payload.sessionId ?? null,
    };
    await this.emitClarityEvent('clarity.spend.requested', requested, previous, -spend.spendDelta, meta, {
      sourceEventId: event.id,
      viewer: event.payload.viewer,
      likeCount: event.payload.like.count,
      consumedLikes: spend.consumedLikes,
    });

    this.state = {
      clarity: requested,
      likeAccumulator: spend.nextAccumulator,
    };
    this.persistState();

    await this.emitClarityEvent('clarity.spend.applied', this.state.clarity, previous, -spend.spendDelta, meta, {
      sourceEventId: event.id,
      viewer: event.payload.viewer,
      likeCount: event.payload.like.count,
      consumedLikes: spend.consumedLikes,
    });
    await this.emitClarityEvent('clarity.changed', this.state.clarity, previous, -spend.spendDelta, meta, {
      sourceEventId: event.id,
      viewer: event.payload.viewer,
      likeCount: event.payload.like.count,
      consumedLikes: spend.consumedLikes,
    });
  }

  async onFollow(event: IntakeViewerFollowEvent): Promise<void> {
    if (!this.cfg.enabled) return;
    if (!(await this.shouldProcessIntakeEvent(event))) return;
    const delta = computeFollowDelta(event, this.cfg);
    if (delta === 0) return;
    const previous = this.state.clarity.score;
    const next = adjustClarityState(this.state.clarity, delta, new Date(), 'follow delta');
    this.state = {
      ...this.state,
      clarity: next,
    };
    this.persistState();
    await this.emitClarityEvent(
      'clarity.changed',
      next,
      previous,
      delta,
      {
        source: event.source,
        correlationId: event.correlationId,
        causationId: event.id,
        actorUserId: event.payload.actorUserId ?? null,
        sessionId: event.payload.sessionId ?? null,
      },
      {
        sourceEventId: event.id,
        viewer: event.payload.viewer,
        followCount: event.payload.follow.count ?? 1,
      }
    );
  }

  async applyTestCurse(
    input: CurseApplyRequest,
    meta?: Partial<CurseActionMeta>
  ): Promise<CurseDispatchResult> {
    const correlationId = meta?.correlationId ?? randomUUID();
    const viewer = input.viewer ?? DEFAULT_TEST_VIEWER;
    return this.applyCurseRequest(
      {
        curseType: input.curseType,
        label: 'Galaxy Clarity',
        durationMs: this.cfg.galaxyDurationMs,
        sourceEventId: `operator-curse-${randomUUID()}`,
        viewer,
        metadata: {
          mode: 'operator-test',
        },
        ignoreCooldowns: input.ignoreCooldowns ?? false,
      },
      {
        source: meta?.source ?? eventSource('operator', 'curse.test.apply'),
        correlationId,
        causationId: meta?.causationId,
        actorUserId: meta?.actorUserId ?? null,
        sessionId: meta?.sessionId ?? null,
      }
    );
  }

  async clearActiveCurses(meta?: Partial<CurseActionMeta>): Promise<{
    cleared: number;
    effectResults: EffectExecutionResult[];
  }>;
  async clearActiveCurses(
    meta: Partial<CurseActionMeta> | undefined,
    opts: {
      emitCleanupEffects?: boolean;
      reason?: string;
    }
  ): Promise<{
    cleared: number;
    effectResults: EffectExecutionResult[];
  }>;
  async clearActiveCurses(
    meta?: Partial<CurseActionMeta>,
    opts?: {
      emitCleanupEffects?: boolean;
      reason?: string;
    }
  ): Promise<{
    cleared: number;
    effectResults: EffectExecutionResult[];
  }> {
    const active = this.listModuleActiveCurses();
    const now = new Date();
    const correlationId = meta?.correlationId ?? randomUUID();
    const source = meta?.source ?? eventSource('operator', 'curse.clear');
    const emitCleanupEffects = opts?.emitCleanupEffects ?? true;
    const clearReason = opts?.reason ?? 'operator_clear';
    let clearCauseId = meta?.causationId;

    for (const curse of active) {
      this.clearExpiryTimer(curse.id);
      const cleared = completeCurse(curse, 'cleared', now, {
        clearedBy: 'operator',
      });
      this.ctx.runtime.saveActiveCurse(activeCurseToRecord(cleared));
      const emitted = await this.emitCurseEvent('curse.cleared', cleared, {
        source,
        correlationId,
        causationId: meta?.causationId ?? curse.sourceEventId,
        reason: clearReason,
      });
      clearCauseId = clearCauseId ?? emitted.id;
    }

    const effectResults = emitCleanupEffects
      ? await this.dispatchEffects(buildClearEffects(this.cfg), {
          source,
          correlationId,
          causationId: clearCauseId,
          actorUserId: meta?.actorUserId ?? null,
          sessionId: meta?.sessionId ?? null,
        })
      : [];

    return {
      cleared: active.length,
      effectResults,
    };
  }

  async adjustClarity(
    delta: number,
    reason = 'operator adjustment',
    meta?: Partial<CurseActionMeta>
  ): Promise<ClarityState> {
    const now = new Date();
    const previous = this.state.clarity.score;
    const next = adjustClarityState(this.state.clarity, delta, now, reason);
    this.state = {
      ...this.state,
      clarity: next,
    };
    this.persistState();
    await this.emitClarityEvent(
      'clarity.changed',
      next,
      previous,
      delta,
      {
        source: meta?.source ?? eventSource('operator', 'curse.clarity'),
        correlationId: meta?.correlationId ?? randomUUID(),
        causationId: meta?.causationId,
        actorUserId: meta?.actorUserId ?? null,
        sessionId: meta?.sessionId ?? null,
      },
      {
        reason,
      }
    );
    return next;
  }

  getLiveTikTokGateStatus(): CurseLiveTikTokGateStatus {
    const nowIso = new Date().toISOString();
    const state = loadLiveTikTokGateState(this.ctx.settings, nowIso);
    const canProcessLiveInput = this.cfg.allowLiveTikTokInput && state.armed;
    return {
      configAllowsInput: this.cfg.allowLiveTikTokInput,
      armed: state.armed,
      canProcessLiveInput,
      ...(canProcessLiveInput
        ? {}
        : {
            blockedReason: this.cfg.allowLiveTikTokInput
              ? 'live_tiktok_disarmed'
              : 'live_tiktok_config_disabled',
          }),
      updatedAt: state.updatedAt,
      armedAt: state.armedAt ?? null,
      disarmedAt: state.disarmedAt ?? null,
      lastChangedBy: state.lastChangedBy ?? null,
    };
  }

  private async applyCurseRequest(
    request: CurseRequest,
    meta: CurseActionMeta
  ): Promise<CurseDispatchResult> {
    const requestedEvent = await this.emitCurseEvent('curse.requested', {
      id: `requested-${request.sourceEventId}`,
      curseType: request.curseType,
      label: request.label,
      status: 'requested',
      startedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + request.durationMs).toISOString(),
      correlationId: meta.correlationId,
      sourceEventId: request.sourceEventId,
      viewer: request.viewer,
      metadata: request.metadata,
    }, {
      source: meta.source,
      correlationId: meta.correlationId,
      causationId: meta.causationId,
    });

    if (!this.cfg.enabled) {
      await this.emitCurseEvent(
        'curse.rejected',
        {
          id: `rejected-${request.sourceEventId}`,
          curseType: request.curseType,
          label: request.label,
          status: 'rejected',
          startedAt: new Date().toISOString(),
          expiresAt: new Date().toISOString(),
          correlationId: meta.correlationId,
          sourceEventId: request.sourceEventId,
          viewer: request.viewer,
        },
        {
          source: meta.source,
          correlationId: meta.correlationId,
          causationId: requestedEvent.id,
          reason: 'disabled',
        }
      );
      return { status: 'rejected', reason: 'disabled', effectResults: [] };
    }

    if (this.configErrors.length > 0) {
      await this.emitCurseEvent(
        'curse.rejected',
        {
          id: `rejected-${request.sourceEventId}`,
          curseType: request.curseType,
          label: request.label,
          status: 'rejected',
          startedAt: new Date().toISOString(),
          expiresAt: new Date().toISOString(),
          correlationId: meta.correlationId,
          sourceEventId: request.sourceEventId,
          viewer: request.viewer,
        },
        {
          source: meta.source,
          correlationId: meta.correlationId,
          causationId: requestedEvent.id,
          reason: 'config_invalid',
          details: {
            configErrors: this.configErrors,
          },
        }
      );
      return { status: 'rejected', reason: 'config_invalid', effectResults: [] };
    }

    const now = new Date();
    if (!request.ignoreCooldowns) {
      const blocked = findCooldownBlocks(
        this.ctx.runtime,
        this.cfg,
        request.curseType,
        request.viewer,
        now.toISOString()
      );
      if (blocked.length > 0) {
        await this.emitCurseEvent(
          'curse.rejected',
          {
            id: `rejected-${request.sourceEventId}`,
            curseType: request.curseType,
            label: request.label,
            status: 'rejected',
            startedAt: now.toISOString(),
            expiresAt: now.toISOString(),
            correlationId: meta.correlationId,
            sourceEventId: request.sourceEventId,
            viewer: request.viewer,
          },
          {
            source: meta.source,
            correlationId: meta.correlationId,
            causationId: requestedEvent.id,
            reason: 'cooldown',
            details: {
              blocked,
            },
          }
        );
        return { status: 'rejected', reason: 'cooldown', effectResults: [] };
      }
    }

    const existing = this.listModuleActiveCurses().find(
      (curse) => curse.curseType === request.curseType
    );

    try {
      if (existing) {
        const extended = extendActiveCurse(existing, request.durationMs, now);
        this.ctx.runtime.saveActiveCurse(activeCurseToRecord(extended));
        this.scheduleExpiry(extended);
        applyCooldowns(this.ctx.runtime, this.cfg, request.curseType, request.viewer, now, meta.correlationId);
        const event = await this.emitCurseEvent('curse.extended', extended, {
          source: meta.source,
          correlationId: meta.correlationId,
          causationId: requestedEvent.id,
          details: request.metadata,
        });
        const effectResults = await this.dispatchEffects(buildApplyEffects(this.cfg, extended), {
          source: meta.source,
          correlationId: meta.correlationId,
          causationId: event.id,
          actorUserId: meta.actorUserId,
          sessionId: meta.sessionId,
        });
        return { status: 'extended', curse: extended, effectResults };
      }

      const curse = createActiveCurse({
        curseType: request.curseType,
        label: request.label,
        durationMs: request.durationMs,
        correlationId: meta.correlationId,
        sourceEventId: request.sourceEventId,
        viewer: request.viewer,
        metadata: request.metadata,
        now,
      });
      this.ctx.runtime.saveActiveCurse(activeCurseToRecord(curse));
      this.scheduleExpiry(curse);
      applyCooldowns(this.ctx.runtime, this.cfg, request.curseType, request.viewer, now, meta.correlationId);
      const event = await this.emitCurseEvent('curse.applied', curse, {
        source: meta.source,
        correlationId: meta.correlationId,
        causationId: requestedEvent.id,
        details: request.metadata,
      });
      const effectResults = await this.dispatchEffects(buildApplyEffects(this.cfg, curse), {
        source: meta.source,
        correlationId: meta.correlationId,
        causationId: event.id,
        actorUserId: meta.actorUserId,
        sessionId: meta.sessionId,
      });
      return { status: 'applied', curse, effectResults };
    } catch (err) {
      await this.emitCurseEvent(
        'curse.failed',
        {
          id: `failed-${request.sourceEventId}`,
          curseType: request.curseType,
          label: request.label,
          status: 'failed',
          startedAt: now.toISOString(),
          expiresAt: now.toISOString(),
          correlationId: meta.correlationId,
          sourceEventId: request.sourceEventId,
          viewer: request.viewer,
          metadata: request.metadata,
        },
        {
          source: meta.source,
          correlationId: meta.correlationId,
          causationId: requestedEvent.id,
          reason: 'state_transition_error',
          details: {
            message: (err as Error).message,
          },
        }
      );
      throw err;
    }
  }

  private async expireCurse(curseId: string): Promise<void> {
    const curse = this.listModuleActiveCurses().find((item) => item.id === curseId);
    if (!curse) {
      this.clearExpiryTimer(curseId);
      return;
    }
    this.clearExpiryTimer(curseId);
    const expired = completeCurse(curse, 'expired', new Date(), {
      expiredBy: 'timer',
    });
    this.ctx.runtime.saveActiveCurse(activeCurseToRecord(expired));
    const event = await this.emitCurseEvent('curse.expired', expired, {
      source: eventSource('module', 'curse.expiration'),
      correlationId: expired.correlationId,
      causationId: expired.sourceEventId,
      reason: 'timer',
    });
    if (this.listModuleActiveCurses().length === 0) {
      await this.dispatchEffects(buildClearEffects(this.cfg), {
        source: eventSource('module', 'curse.expiration'),
        correlationId: expired.correlationId,
        causationId: event.id,
      });
    }
  }

  private async shouldProcessIntakeEvent(event: {
    id: string;
    type: string;
    correlationId: string;
    source: EngineEventSource;
    payload: {
      platform: string;
      viewer?: ViewerIdentity;
    };
  }): Promise<boolean> {
    const sourceMode = this.classifyIntakeSource(event.source, event.payload.platform);
    if (sourceMode !== 'live_tiktok') {
      return true;
    }
    const gate = this.getLiveTikTokGateStatus();
    if (gate.canProcessLiveInput) {
      return true;
    }
    await this.emitIntakeIgnored(event, sourceMode, gate.blockedReason ?? 'live_tiktok_disarmed');
    return false;
  }

  private classifyIntakeSource(
    source: EngineEventSource,
    platform: string | undefined
  ): 'manual' | 'fixture' | 'live_tiktok' | 'other' {
    if (platform === 'manual' || source.kind === 'operator') {
      return 'manual';
    }
    if (
      platform === 'fixture' ||
      source.id === 'tiktok.fixture' ||
      (source.kind === 'system' && source.id === 'tiktok.fixture')
    ) {
      return 'fixture';
    }
    if (platform === 'tiktok' || source.kind === 'tiktok') {
      return 'live_tiktok';
    }
    return 'other';
  }

  private async emitIntakeIgnored(
    event: {
      id: string;
      type: string;
      correlationId: string;
      source: EngineEventSource;
      payload: {
        platform: string;
        viewer?: ViewerIdentity;
      };
    },
    sourceMode: string,
    reason: string
  ): Promise<void> {
    emitEngineEvent(
      this.ctx.db,
      createEngineEvent({
        type: 'intake.ignored',
        source: event.source,
        correlationId: event.correlationId,
        causationId: event.id,
        moduleId: CURSE_MODULE_ID,
        payload: {
          intakeType: event.type,
          sourceEventId: event.id,
          sourceMode,
          reason,
          viewer: event.payload.viewer,
          details: {
            platform: event.payload.platform,
            liveTikTokGate: this.getLiveTikTokGateStatus(),
          },
        },
      }) as EngineEvent
    );
  }

  private restoreActiveCurseTimers(): void {
    for (const curse of this.listModuleActiveCurses()) {
      this.scheduleExpiry(curse);
    }
  }

  private scheduleExpiry(curse: ActiveCurse): void {
    this.clearExpiryTimer(curse.id);
    const delayMs = Math.max(0, new Date(curse.expiresAt).getTime() - Date.now());
    const timer = setTimeout(() => {
      void this.expireCurse(curse.id);
    }, delayMs);
    this.expiryTimers.set(curse.id, timer);
  }

  private clearExpiryTimer(curseId: string): void {
    const existing = this.expiryTimers.get(curseId);
    if (!existing) return;
    clearTimeout(existing);
    this.expiryTimers.delete(curseId);
  }

  private listModuleActiveCurses(): ActiveCurse[] {
    return this.ctx.runtime
      .listActiveCurses()
      .map(recordToActiveCurse)
      .filter((curse) => curse.curseType === 'galaxy_clarity');
  }

  private persistState(): void {
    saveCurseModuleState(this.ctx.settings, this.state);
  }

  private async dispatchEffects(
    intents: ReturnType<typeof buildApplyEffects> | ReturnType<typeof buildClearEffects>,
    meta: Partial<CurseActionMeta> & { source: EngineEventSource; correlationId: string }
  ): Promise<EffectExecutionResult[]> {
    const results: EffectExecutionResult[] = [];
    for (const intent of intents) {
      const result = await this.ctx.effects.dispatch(intent, {
        source: meta.source,
        moduleId: CURSE_MODULE_ID,
        correlationId: meta.correlationId,
        causationId: meta.causationId,
        actorUserId: meta.actorUserId ?? null,
        sessionId: meta.sessionId ?? null,
      });
      results.push(result);
      if (result.status === 'failed' || result.status === 'timed_out') {
        this.ctx.logger.warn(
          { effectKind: intent.kind, message: result.message, details: result.details },
          'curse module output effect failed'
        );
      }
    }
    return results;
  }

  private async emitCurseEvent(
    type: CurseLifecycleEventType,
    curse: ActiveCurse,
    meta: {
      source: EngineEventSource;
      correlationId: string;
      causationId?: string;
      reason?: string;
      details?: Record<string, unknown>;
    }
  ) {
    const event = createEngineEvent({
      type,
      source: meta.source,
      correlationId: meta.correlationId,
      ...(meta.causationId ? { causationId: meta.causationId } : {}),
      moduleId: CURSE_MODULE_ID,
      payload: {
        curseId: curse.id,
        curseType: curse.curseType,
        label: curse.label,
        status: type.replace('curse.', ''),
        sourceEventId: curse.sourceEventId,
        viewer: curse.viewer,
        expiresAt: curse.expiresAt,
        reason: meta.reason,
        details: {
          ...(curse.metadata ?? {}),
          ...(meta.details ?? {}),
        },
      },
    });
    emitEngineEvent(this.ctx.db, event);
    return event;
  }

  private async emitClarityEvent(
    type: ClarityEventType,
    next: ClarityState,
    previousScore: number,
    delta: number,
    meta: CurseActionMeta,
    details?: Record<string, unknown>
  ): Promise<void> {
    const event = createEngineEvent({
      type,
      source: meta.source,
      correlationId: meta.correlationId,
      ...(meta.causationId ? { causationId: meta.causationId } : {}),
      moduleId: CURSE_MODULE_ID,
      payload: {
        score: next.score,
        previousScore,
        delta,
        reason: next.reason,
        actorUserId: meta.actorUserId ?? null,
        sessionId: meta.sessionId ?? null,
        sourceEventId:
          typeof details?.sourceEventId === 'string' ? details.sourceEventId : undefined,
        viewer: isViewer(details?.viewer) ? details?.viewer : undefined,
        details,
      },
    });
    emitEngineEvent(this.ctx.db, event);
  }
}

function safeParseJson(raw: string | null | undefined): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function isViewer(value: unknown): value is ViewerIdentity {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export const DEFAULT_CURSE_STATE = defaultCurseModuleState;
export { viewerCooldownKey, typeCooldownKey, globalCooldownKey };
