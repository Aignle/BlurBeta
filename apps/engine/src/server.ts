/**
 * Engine HTTP server: dashboard + module API routes + session controls.
 */

import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import formbody from '@fastify/formbody';
import type { ConnectorHealth, ModuleContext, RuntimeStateStore, Logger } from '@sie/core';
import { emitEngineEvent } from '@sie/core';
import {
  loadLiveTikTokGateState,
  saveLiveTikTokGateState,
  type CurseStateSnapshot,
} from '@sie/module-curse';
import {
  ENGINE_EVENT_SECRET_HEADER,
  createEngineEvent,
  eventSource,
  type EngineEvent,
  type NominationStatus,
  type WalkonNomination,
} from '@sie/shared';
import { renderHome } from './dashboard/views.js';
import type { PreflightReport } from './preflight.js';
import type { SessionManager } from './session.js';
import {
  IntakeValidationError,
  type TikTokInputConnector,
} from './connectors/tiktok/index.js';

export async function buildServer(opts: {
  ctx: ModuleContext;
  session: SessionManager;
  logger: Logger;
  agentEventSecret: string;
  agentStatus: () => Promise<{
    playing: boolean;
    currentFile: string | null;
    queueLength: number;
    cooldownRemainingSeconds: number;
    version?: string;
    protocolVersion?: number;
    callbackEventSchemaVersion?: number;
    supportedPlaybackAckStates?: readonly string[];
  } | null>;
  connectorHealth: () => ConnectorHealth[];
  runtimeStore: RuntimeStateStore;
  tiktok: TikTokInputConnector;
  curseState: () => CurseStateSnapshot | null;
  panicReset: () => Promise<{
    correlationId: string;
    expiredActiveCurses: number;
    resetTargets: string[];
    resetResults: Array<{
      target: string;
      kind: string;
      status: string;
      connectorId: string;
      message?: string;
      details?: Record<string, unknown>;
    }>;
    failures: Array<{
      target: string;
      kind: string;
      status: string;
      connectorId: string;
      message?: string;
      details?: Record<string, unknown>;
    }>;
  }>;
  preflight: () => Promise<PreflightReport>;
  panicResetAvailable?: () => boolean;
  correlationDebugAvailable?: () => boolean;
}): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(formbody);
  const panicResetAvailable = () => opts.panicResetAvailable?.() ?? true;
  const correlationDebugAvailable = () => opts.correlationDebugAvailable?.() ?? true;

  app.post<{ Body: unknown }>('/api/agent/events', async (req, reply) => {
    const provided = req.headers[ENGINE_EVENT_SECRET_HEADER];
    if (provided !== opts.agentEventSecret) {
      reply.code(401);
      return { ok: false, code: 'unauthorized', message: 'bad event secret' };
    }
    const ev = req.body as Partial<EngineEvent> | undefined;
    if (
      !ev ||
      typeof ev.id !== 'string' ||
      typeof ev.type !== 'string' ||
      typeof ev.correlationId !== 'string' ||
      typeof ev.source?.kind !== 'string' ||
      typeof ev.payload !== 'object'
    ) {
      reply.code(400);
      return { ok: false, code: 'bad_request', message: 'invalid engine event envelope' };
    }
    if (ev.type === 'playback.completed') {
      const payload = ev.payload as unknown as Record<string, unknown>;
      if (
        typeof payload.playbackId !== 'string' ||
        typeof payload.filename !== 'string'
      ) {
        reply.code(400);
        return { ok: false, code: 'bad_request', message: 'invalid playback.completed payload' };
      }
    }
    const remembered = opts.runtimeStore.rememberIdempotencyKey({
      key: `engine-event:${ev.id}`,
      source: `agent-callback:${ev.type}`,
      firstSeenAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      correlationId: ev.correlationId,
    });
    if (!remembered) {
      return { ok: true, duplicate: true };
    }
    emitEngineEvent(opts.ctx.db, ev as EngineEvent);
    return { ok: true };
  });

  app.get('/', async (_req, reply) => {
    const { ctx, session, agentStatus, connectorHealth, runtimeStore } = opts;
    const list = (status: NominationStatus, lim?: number) =>
      ctx.db
        .prepare<[string, number], WalkonNomination & Record<string, unknown>>(
          'SELECT * FROM walkon_nominations WHERE status = ? ORDER BY id DESC LIMIT ?'
        )
        .all(status, lim ?? 50);
    const voting = list('voting', 50);
    const queued = list('queued', 50);
    const ready = list('ready', 50);
    const rejected = list('rejected', 10);
    const errors = ctx.db
      .prepare<[], { ts: number; event: string; data_json: string | null }>(
        `SELECT ts, event, data_json FROM event_logs WHERE level = 'error' ORDER BY id DESC LIMIT 50`
      )
      .all()
      .map((r) => ({ ts: r.ts, event: r.event, data: r.data_json }));
    const status = await agentStatus();

    reply.header('content-type', 'text/html; charset=utf-8');
    return renderHome({
      sessionId: session.current(),
      voting: voting.map(rowToCamel),
      queued: queued.map(rowToCamel),
      ready: ready.map(rowToCamel),
      rejected: rejected.map(rowToCamel),
      errors,
      agent: {
        reachable: status != null,
        playing: status?.playing ?? false,
        currentFile: status?.currentFile ?? null,
        queueLength: status?.queueLength ?? 0,
        cooldownRemainingSeconds: status?.cooldownRemainingSeconds ?? 0,
        version: status?.version ?? null,
        protocolVersion: status?.protocolVersion ?? null,
      },
      connectors: connectorHealth(),
      activeEffects: runtimeStore.listActiveEffects(),
      activeCurses: runtimeStore.listActiveCurses(),
      cooldowns: runtimeStore.listCooldowns(new Date().toISOString()),
      recentEffectFailures: runtimeStore.listRecentEffectFailures(10),
    });
  });

  app.get('/api/session', async () => ({ sessionId: opts.session.current() }));

  app.post('/api/session/start', async (_req, reply) => {
    const r = opts.session.start();
    reply.redirect('/');
    return r;
  });

  app.post('/api/session/end', async (_req, reply) => {
    const r = opts.session.end();
    reply.redirect('/');
    return r;
  });

  app.get('/api/logs', async (req) => {
    const q = req.query as { module?: string; limit?: string };
    const limit = Math.min(500, Number(q.limit ?? 100));
    if (q.module) {
      return opts.ctx.db
        .prepare<[string, number]>(
          'SELECT * FROM event_logs WHERE module = ? ORDER BY id DESC LIMIT ?'
        )
        .all(q.module, limit);
    }
    return opts.ctx.db
      .prepare<[number]>('SELECT * FROM event_logs ORDER BY id DESC LIMIT ?')
      .all(limit);
  });

  app.get('/api/intake/recent', async (req) => {
    const q = req.query as { limit?: string };
    const limit = Math.min(200, Number(q.limit ?? 50));
    return opts.ctx.db
      .prepare<[number]>(
        "SELECT * FROM event_logs WHERE event LIKE 'intake.%' ORDER BY id DESC LIMIT ?"
      )
      .all(limit);
  });

  app.get('/api/connectors', async () => ({
    connectors: opts.connectorHealth(),
  }));

  app.get('/api/runtime', async () => ({
    activeEffects: opts.runtimeStore.listActiveEffects(),
    activeCurses: opts.runtimeStore.listActiveCurses(),
    cooldowns: opts.runtimeStore.listCooldowns(new Date().toISOString()),
    recentEffectFailures: opts.runtimeStore.listRecentEffectFailures(25),
    connectorStatusEvents: opts.runtimeStore.listConnectorStatusEvents(25),
  }));

  app.get('/api/preflight', async () => opts.preflight());

  const buildLiveTikTokStatusReport = async (preflight?: PreflightReport) => {
    const report = preflight ?? await opts.preflight();
    const connectorHealth = opts.connectorHealth();
    const curseState = opts.curseState();
    const tiktokHealth = connectorHealth.find((health) => health.connectorId === 'tiktok') ?? null;
    const serialHealth = connectorHealth.find((health) => health.connectorId === 'serial') ?? null;
    const capabilityMap = new Map(report.capabilities.map((capability) => [capability.id, capability]));
    const lastSuccessfulManualRehearsal = opts.ctx.settings.get<Record<string, unknown> | null>(
      'engine',
      'last_manual_rehearsal',
      null
    );
    const storedGate = loadLiveTikTokGateState(opts.ctx.settings, new Date().toISOString());
    const liveGate = curseState?.liveTikTokGate ?? {
      configAllowsInput: false,
      armed: storedGate.armed,
      canProcessLiveInput: false,
      blockedReason: 'curse_module_unavailable',
      updatedAt: storedGate.updatedAt,
      armedAt: storedGate.armedAt ?? null,
      disarmedAt: storedGate.disarmedAt ?? null,
      lastChangedBy: storedGate.lastChangedBy ?? null,
    };
    const liveTikTokConnected =
      tiktokHealth?.details?.mode === 'live' && booleanDetail(tiktokHealth, 'connected');
    const serialMode = describeSerialMode(serialHealth);
    const serialAudienceCertified = booleanDetail(serialHealth, 'audienceCertified');
    const liveIntakeCapability = capabilityMap.get('realTiktokIntake') ?? null;
    const curseLiveCapability = capabilityMap.get('curseLiveTikTokUse') ?? null;
    const liveTikTokArmBlockers = [
      liveTikTokConnected ? null : 'TikTok live transport is not connected',
      ...(liveIntakeCapability?.safe === false
        ? liveIntakeCapability.blockers ?? [liveIntakeCapability.message]
        : []),
      ...(curseLiveCapability?.safe === false
        ? (curseLiveCapability.blockers ?? [curseLiveCapability.message]).filter(
            (blocker) => blocker !== 'CURSE_ALLOW_LIVE_TIKTOK_INPUT is disabled'
          )
        : []),
      curseState?.enabled ? null : 'curse module is disabled',
      liveGate.configAllowsInput ? null : 'CURSE_ALLOW_LIVE_TIKTOK_INPUT is disabled',
      lastSuccessfulManualRehearsal?.passed === true
        ? null
        : 'manual rehearsal has not passed yet',
      panicResetAvailable() ? null : 'panic reset is not available',
      curseState?.configuredOutputs.serial && serialMode === 'live' && !serialAudienceCertified
        ? 'serial live hardware is not audience-certified'
        : null,
    ]
      .filter((item): item is string => item != null)
      .filter((item, index, items) => items.indexOf(item) === index);
    const liveTikTokCanTriggerCurse = liveGate.armed && liveTikTokArmBlockers.length === 0;
    const liveTikTokObserveOnly = liveTikTokConnected && !liveTikTokCanTriggerCurse;

    return {
      armed: liveGate.armed,
      configAllowsInput: liveGate.configAllowsInput,
      liveTikTokConnected,
      liveTikTokObserveOnly,
      liveTikTokCanTriggerCurse,
      liveTikTokBlockedReason:
        liveTikTokCanTriggerCurse
          ? null
          : liveGate.armed
            ? liveTikTokArmBlockers[0] ?? liveGate.blockedReason ?? null
            : liveGate.blockedReason ?? liveTikTokArmBlockers[0] ?? null,
      liveTikTokArmBlockers,
      liveTikTokEventCounters: asRecord(tiktokHealth?.details?.eventCounters),
      liveTikTokDuplicateSuppressedCount: numericDetail(
        tiktokHealth,
        'duplicateSuppressedCount'
      ),
      lastLiveTikTokEventAt: stringDetail(tiktokHealth, 'lastEventAt'),
      lastLiveTikTokEmittedEventAt: stringDetail(tiktokHealth, 'lastEmittedEventAt'),
      gateUpdatedAt: liveGate.updatedAt,
      gateArmedAt: liveGate.armedAt ?? null,
      gateDisarmedAt: liveGate.disarmedAt ?? null,
      gateLastChangedBy: liveGate.lastChangedBy ?? null,
      serialAudienceCertified,
      serialMode,
      lastSuccessfulManualRehearsal,
      commands: {
        arm: "Invoke-RestMethod -Method Post -Uri \"http://127.0.0.1:4310/api/operator/live-tiktok/arm\"",
        disarm:
          "Invoke-RestMethod -Method Post -Uri \"http://127.0.0.1:4310/api/operator/live-tiktok/disarm\"",
        status:
          "Invoke-RestMethod -Method Get -Uri \"http://127.0.0.1:4310/api/operator/live-tiktok/status\"",
      },
      health: tiktokHealth,
    };
  };

  const buildOperatorReadinessReport = async () => {
    const preflight = await opts.preflight();
    const curseState = opts.curseState();
    const connectorHealth = opts.connectorHealth();
    const capabilityMap = new Map(preflight.capabilities.map((capability) => [capability.id, capability]));
    const blockingIssues = collectStatusMessages(preflight, 'fail');
    const warnings = collectStatusMessages(preflight, 'warn');
    const tiktokHealth = connectorHealth.find((health) => health.connectorId === 'tiktok') ?? null;
    const agentAudioHealth =
      connectorHealth.find((health) => health.connectorId === 'agent-audio') ?? null;
    const obsHealth = connectorHealth.find((health) => health.connectorId === 'obs') ?? null;
    const overlayHealth =
      connectorHealth.find((health) => health.connectorId === 'overlay-tcp') ?? null;
    const serialHealth = connectorHealth.find((health) => health.connectorId === 'serial') ?? null;
    const liveTikTokStatus = await buildLiveTikTokStatusReport(preflight);
    const cooldowns = opts.runtimeStore.listCooldowns(new Date().toISOString());
    const recentEffectFailures = opts.runtimeStore
      .listRecentEffectFailures(10)
      .map((record) => ({
        ...record,
        payload: parseMaybeJson(record.payloadJson),
        details: parseMaybeJson(record.detailsJson),
      }));
    const lastSuccessfulManualRehearsal = opts.ctx.settings.get<
      Record<string, unknown> | null
    >('engine', 'last_manual_rehearsal', null);
    const overlayClientCount = numericDetail(overlayHealth, 'connectedClients');
    const overlayListenerRunning = booleanDetail(overlayHealth, 'listenerRunning');
    const serialMode = describeSerialMode(serialHealth);
    const manualRehearsalBlockers = [
      capabilityMap.get('manualIntakeTesting')?.safe === true
        ? null
        : 'manual intake testing is not ready',
      capabilityMap.get('curseManualTesting')?.safe === true
        ? null
        : 'curse manual testing is not ready',
      curseState?.enabled ? null : 'curse module is disabled',
      panicResetAvailable() ? null : 'panic reset is not available',
      correlationDebugAvailable() ? null : 'correlation debug endpoint is not available',
      curseState?.configuredOutputs.audio
        ? capabilityMap.get('walkonAudioTesting')?.safe === true
          ? null
          : 'agent-audio output is enabled but not ready'
        : null,
      curseState?.configuredOutputs.obs
        ? connectorReadyForRehearsal(obsHealth)
          ? null
          : 'OBS output is enabled but not ready for rehearsal'
        : null,
      curseState?.configuredOutputs.overlay
        ? overlayListenerRunning
          ? null
          : 'overlay output is enabled but listener is not running'
        : null,
      curseState?.configuredOutputs.overlay
        ? overlayClientCount > 0
          ? null
          : 'overlay output is enabled but no overlay clients are connected'
        : null,
      curseState?.configuredOutputs.serial
        ? serialMode === 'disabled'
          ? 'serial output is enabled but the serial connector is disabled'
          : null
        : null,
      curseState?.configuredOutputs.serial && serialMode === 'live'
        ? capabilityMap.get('realSerialUse')?.safe === true
          ? null
          : 'serial output is enabled for live hardware but serial is not safe-ready'
          : null,
    ].filter((item): item is string => item != null);
    const manualRehearsalReady = manualRehearsalBlockers.length === 0;
    const serialAudienceSafe =
      serialMode === 'live' &&
      capabilityMap.get('realSerialUse')?.safe === true &&
      liveTikTokStatus.serialAudienceCertified;

    if (curseState?.configuredOutputs.obs && booleanDetail(obsHealth, 'dryRun')) {
      warnings.push('connector.obs: OBS output is in dry-run mode; rehearsal will not prove live OBS execution');
    }
    if (curseState?.configuredOutputs.serial && serialMode === 'dry-run') {
      warnings.push('connector.serial: serial output is in dry-run mode; keep it that way until bench reset behavior is proven');
    }
    if (lastSuccessfulManualRehearsal?.passed !== true) {
      warnings.push('rehearsal: no successful manual Galaxy rehearsal has been recorded yet');
    }
    if (liveTikTokStatus.liveTikTokObserveOnly) {
      warnings.push('tiktok: live TikTok is connected in observe-only mode');
    }
    if (serialMode === 'live' && !serialAudienceSafe) {
      warnings.push('serial: live serial hardware is not audience-certified for viewer-triggered use');
    }

    const liveTikTokOperationalBlockers = liveTikTokStatus.liveTikTokArmBlockers.filter(
      (blocker) =>
        blocker !== 'CURSE_ALLOW_LIVE_TIKTOK_INPUT is disabled' &&
        blocker !== 'manual rehearsal has not passed yet' &&
        blocker !== 'live_tiktok_disarmed'
    );

    return {
      ok: blockingIssues.length === 0,
      ranAt: preflight.ranAt,
      manualRehearsalReady,
      liveTikTokReady: liveTikTokStatus.liveTikTokCanTriggerCurse,
      serialAudienceSafe,
      liveTikTokConnected: liveTikTokStatus.liveTikTokConnected,
      liveTikTokObserveOnly: liveTikTokStatus.liveTikTokObserveOnly,
      liveTikTokCanTriggerCurse: liveTikTokStatus.liveTikTokCanTriggerCurse,
      liveTikTokBlockedReason: liveTikTokStatus.liveTikTokBlockedReason,
      lastLiveTikTokEventAt: liveTikTokStatus.lastLiveTikTokEventAt,
      liveTikTokEventCounters: liveTikTokStatus.liveTikTokEventCounters,
      liveTikTokDuplicateSuppressedCount: liveTikTokStatus.liveTikTokDuplicateSuppressedCount,
      engine: {
        status: 'running',
        summary: preflight.summary,
      },
      tiktok: {
        mode: tiktokHealth?.details?.mode ?? 'disabled',
        health: tiktokHealth,
        manualIntakeTesting: capabilityMap.get('manualIntakeTesting') ?? null,
        fixtureTiktokIntake: capabilityMap.get('fixtureTiktokIntake') ?? null,
        realTiktokIntake: capabilityMap.get('realTiktokIntake') ?? null,
        liveGate: liveTikTokStatus,
      },
      curse: {
        enabled: curseState?.enabled ?? false,
        activeCurseCount: curseState?.activeCurses.length ?? 0,
        clarityScore: curseState?.clarity.score ?? 0,
        configuredOutputs: curseState
          ? {
              overlay: curseState.configuredOutputs.overlay,
              obs: curseState.configuredOutputs.obs,
              serial: curseState.configuredOutputs.serial,
              audio: curseState.configuredOutputs.audio,
            }
          : null,
        manualTesting: capabilityMap.get('curseManualTesting') ?? null,
        fixtureTesting: capabilityMap.get('curseFixtureTesting') ?? null,
        liveTikTokUse: capabilityMap.get('curseLiveTikTokUse') ?? null,
      },
      connectors: {
        agentAudio: {
          health: agentAudioHealth,
          readiness: capabilityMap.get('walkonAudioTesting') ?? null,
        },
        obs: {
          mode: describeConnectorMode(obsHealth),
          health: obsHealth,
          readiness: capabilityMap.get('realObsUse') ?? null,
        },
        overlay: {
          health: overlayHealth,
          listenerRunning: overlayListenerRunning,
          connectedClients: overlayClientCount,
          readiness: capabilityMap.get('realOverlayUse') ?? null,
        },
        serial: {
          mode: serialMode,
          health: serialHealth,
          readiness: capabilityMap.get('realSerialUse') ?? null,
        },
      },
      panicReset: {
        available: panicResetAvailable(),
        returnsJsonSummary: true,
        audioStopSupported: true,
        command: "Invoke-RestMethod -Method Post -Uri \"http://127.0.0.1:4310/api/system/panic-reset\" -Headers @{Accept='application/json'}",
      },
      correlationDebug: {
        available: correlationDebugAvailable(),
        pathTemplate: '/api/debug/correlation/:correlationId',
      },
      rehearsal: {
        endpoint: '/api/rehearsal/galaxy',
        lastSuccessfulManualRehearsal,
      },
      liveTikTokGate: liveTikTokStatus,
      activeCurses: curseState?.activeCurses ?? [],
      activeCooldowns: cooldowns,
      recentEffectFailures,
      blockingIssues: [
        ...new Set([
          ...blockingIssues,
          ...manualRehearsalBlockers,
          ...liveTikTokOperationalBlockers,
        ]),
      ],
      warnings: [...new Set(warnings)],
      preflight,
    };
  };

  app.get<{
    Params: {
      correlationId: string;
    };
  }>('/api/debug/correlation/:correlationId', async (req) => {
    const correlationId = req.params.correlationId;
    const events = listCorrelationEvents(opts.ctx.db, correlationId);
    return {
      correlationId,
      eventCount: events.length,
      events,
    };
  });

  app.get('/api/operator/readiness', async () => buildOperatorReadinessReport());

  app.get('/api/operator/rehearsal-readiness', async () =>
    buildOperatorReadinessReport()
  );

  app.get('/api/operator/live-tiktok/status', async () => {
    const preflight = await opts.preflight();
    return buildLiveTikTokStatusReport(preflight);
  });

  app.post('/api/operator/live-tiktok/arm', async (req, reply) => {
    const preflight = await opts.preflight();
    const status = await buildLiveTikTokStatusReport(preflight);
    if (status.liveTikTokArmBlockers.length > 0) {
      const correlationId = `live-tiktok-arm-blocked-${Date.now()}`;
      emitEngineEvent(
        opts.ctx.db,
        createEngineEvent({
          type: 'operator.action',
          source: eventSource('operator', 'live-tiktok.arm'),
          correlationId,
          moduleId: 'engine',
          payload: {
            action: 'live_tiktok.arm',
            outcome: 'failed',
            details: {
              blockers: status.liveTikTokArmBlockers,
            },
          },
        }) as EngineEvent
      );
      reply.code(409);
      return {
        ok: false,
        code: 'arm_blocked',
        message: 'live TikTok arming is blocked by safety checks',
        status,
      };
    }
    const nowIso = new Date().toISOString();
    saveLiveTikTokGateState(opts.ctx.settings, {
      armed: true,
      updatedAt: nowIso,
      armedAt: nowIso,
      disarmedAt: status.gateDisarmedAt ?? null,
      lastChangedBy: 'operator_endpoint',
      reason: 'operator_arm',
    });
    emitEngineEvent(
      opts.ctx.db,
      createEngineEvent({
        type: 'operator.action',
        source: eventSource('operator', 'live-tiktok.arm'),
        correlationId: `live-tiktok-arm-${Date.now()}`,
        moduleId: 'engine',
        payload: {
          action: 'live_tiktok.arm',
          outcome: 'completed',
          details: {
            armedAt: nowIso,
          },
        },
      }) as EngineEvent
    );
    return {
      ok: true,
      status: await buildLiveTikTokStatusReport(preflight),
    };
  });

  app.post('/api/operator/live-tiktok/disarm', async () => {
    const current = loadLiveTikTokGateState(opts.ctx.settings, new Date().toISOString());
    const nowIso = new Date().toISOString();
    saveLiveTikTokGateState(opts.ctx.settings, {
      armed: false,
      updatedAt: nowIso,
      armedAt: current.armedAt ?? null,
      disarmedAt: nowIso,
      lastChangedBy: 'operator_endpoint',
      reason: 'operator_disarm',
    });
    emitEngineEvent(
      opts.ctx.db,
      createEngineEvent({
        type: 'operator.action',
        source: eventSource('operator', 'live-tiktok.disarm'),
        correlationId: `live-tiktok-disarm-${Date.now()}`,
        moduleId: 'engine',
        payload: {
          action: 'live_tiktok.disarm',
          outcome: 'completed',
          details: {
            disarmedAt: nowIso,
          },
        },
      }) as EngineEvent
    );
    return {
      ok: true,
      status: await buildLiveTikTokStatusReport(),
    };
  });

  app.post('/api/rehearsal/galaxy', async (req, reply) => {
    const curseState = opts.curseState();
    if (!curseState?.enabled) {
      reply.code(503);
      return {
        ok: false,
        code: 'curse_unavailable',
        message: 'curse module is not enabled for rehearsal',
      };
    }

    const body = ((req.body ?? {}) as Record<string, unknown>);
    const correlationId =
      typeof body.correlationId === 'string' && body.correlationId.trim().length > 0
        ? body.correlationId.trim()
        : `rehearsal-galaxy-${Date.now()}`;
    const waitMs = clampNumber(body.waitMs, 150, 5000, 350);
    const resetFirst = body.resetFirst !== false;
    const clearCurseCooldowns = body.clearCurseCooldowns !== false;
    const upstreamEventId =
      typeof body.upstreamEventId === 'string' && body.upstreamEventId.trim().length > 0
        ? body.upstreamEventId.trim()
        : `rehearsal-galaxy-${Date.now()}`;

    let resetSummary: Awaited<ReturnType<typeof opts.panicReset>> | null = null;
    if (resetFirst) {
      resetSummary = await opts.panicReset();
    }
    const clearedCooldowns = clearCurseCooldowns
      ? opts.ctx.db
          .prepare<[string]>('DELETE FROM cooldowns WHERE key LIKE ?')
          .run('curse:%').changes
      : 0;

    try {
      const result = await opts.tiktok.injectManualGift(
        {
          upstreamEventId,
          correlationId,
          viewer: normalizeRehearsalViewer(body.viewer),
          gift: {
            name: 'Galaxy',
            count: clampNumber(
              readNestedValue(body, 'gift.count'),
              1,
              1000,
              1
            ),
            ...(typeof readNestedValue(body, 'gift.value') === 'number'
            || typeof readNestedValue(body, 'gift.value') === 'string'
              ? {
                  value: clampNumber(readNestedValue(body, 'gift.value'), 1, 1_000_000, 1000),
                }
              : { value: 1000 }),
          },
        },
        extractManualInjectionMeta(body)
      );
      await delay(waitMs);

      const events = listCorrelationEvents(opts.ctx.db, result.correlationId);
      const activeCurseState = opts.curseState();
      const requested = events.filter((event) => event.event === 'curse.requested');
      const applied = events.filter((event) =>
        event.event === 'curse.applied' || event.event === 'curse.extended'
      );
      const effectsRequested = events.filter((event) => event.event === 'effect.requested');
      const effectsCompleted = events.filter((event) => event.event === 'effect.completed');
      const effectsFailed = events.filter((event) =>
        event.event === 'effect.failed' || event.event === 'effect.skipped'
      );
      const playback = events.filter((event) => event.event.startsWith('playback.'));
      const rehearsalPassed =
        result.emitted &&
        applied.length > 0 &&
        effectsFailed.length === 0 &&
        (resetSummary?.failures.length ?? 0) === 0;
      opts.ctx.settings.set('engine', 'last_manual_rehearsal', {
        performedAt: new Date().toISOString(),
        correlationId: result.correlationId,
        passed: rehearsalPassed,
        sourceMode: result.sourceMode,
        effectFailureCount: effectsFailed.length,
        resetFailureCount: resetSummary?.failures.length ?? 0,
      });

      return {
        ok: true,
        rehearsal: {
          correlationId: result.correlationId,
          intake: result,
          passed: rehearsalPassed,
          resetFirst,
          resetSummary,
          clearedCurseCooldowns: clearedCooldowns,
          waitMs,
          events: {
            requested,
            applied,
            effectsRequested,
            effectsCompleted,
            effectsFailed,
            playback,
          },
          activeCurseState: {
            activeCurses: activeCurseState?.activeCurses ?? [],
            clarity: activeCurseState?.clarity ?? null,
            cooldownsActive: activeCurseState?.cooldownsActive ?? [],
          },
          connectorHealth: opts.connectorHealth(),
        },
      };
    } catch (err) {
      return replyWithInputError(reply, err);
    }
  });

  app.post('/api/test/overlay/show', async (req) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const curseId =
      typeof body.curseId === 'string' && body.curseId.trim().length > 0
        ? body.curseId.trim()
        : 'overlay-test-curse';
    const label =
      typeof body.label === 'string' && body.label.trim().length > 0
        ? body.label.trim()
        : 'Overlay Test Curse';
    const durationMs = Math.max(
      1000,
      Number(
        typeof body.durationMs === 'number' || typeof body.durationMs === 'string'
          ? body.durationMs
          : 15000
      )
    );
    return opts.ctx.effects.dispatch(
      {
        kind: 'overlay.curse.show',
        target: 'overlay',
        payload: {
          curseId,
          label,
          durationMs,
        },
      },
      {
        source: eventSource('operator', 'overlay.test'),
        moduleId: 'engine',
      }
    );
  });

  app.post('/api/test/overlay/clear', async () =>
    opts.ctx.effects.dispatch(
      {
        kind: 'overlay.clear',
        target: 'overlay',
        payload: {},
      },
      {
        source: eventSource('operator', 'overlay.test'),
        moduleId: 'engine',
      }
    )
  );

  app.post('/api/test/serial/command', async (req) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const command =
      typeof body.command === 'string' && body.command.trim().length > 0
        ? body.command.trim()
        : 'test';
    const args =
      body.args && typeof body.args === 'object' && !Array.isArray(body.args)
        ? (body.args as Record<string, unknown>)
        : undefined;
    return opts.ctx.effects.dispatch(
      {
        kind: 'serial.command',
        target: 'arduino',
        payload: {
          command,
          ...(args ? { args } : {}),
        },
      },
      {
        source: eventSource('operator', 'serial.test'),
        moduleId: 'engine',
      }
    );
  });

  app.post('/api/test/serial/reset', async () =>
    opts.ctx.effects.dispatch(
      {
        kind: 'serial.reset',
        target: 'arduino',
        payload: {},
      },
      {
        source: eventSource('operator', 'serial.test'),
        moduleId: 'engine',
      }
    )
  );

  app.get('/api/test/intake/fixtures', async () => ({
    fixtures: opts.tiktok.listFixtures(),
  }));

  app.post('/api/test/intake/fixtures/replay', async (req, reply) => {
    const body = ((req.body ?? {}) as Record<string, unknown>);
    try {
      const rawNames = body.names;
      const names =
        rawNames == null
          ? undefined
          : Array.isArray(rawNames)
            ? rawNames.map((item) => {
                if (typeof item !== 'string') {
                  throw new IntakeValidationError('fixture names must be strings');
                }
                return item;
              })
            : (() => {
                throw new IntakeValidationError('names must be an array of strings');
              })();
      return {
        ok: true,
        results: await opts.tiktok.replayFixtures(names, extractManualInjectionMeta(body)),
      };
    } catch (err) {
      return replyWithInputError(reply, err);
    }
  });

  app.post('/api/test/intake/gift', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      return {
        ok: true,
        result: await opts.tiktok.injectManualGift(body, extractManualInjectionMeta(body)),
      };
    } catch (err) {
      return replyWithInputError(reply, err);
    }
  });

  app.post('/api/test/intake/message', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      return {
        ok: true,
        result: await opts.tiktok.injectManualMessage(body, extractManualInjectionMeta(body)),
      };
    } catch (err) {
      return replyWithInputError(reply, err);
    }
  });

  app.post('/api/test/intake/follow', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      return {
        ok: true,
        result: await opts.tiktok.injectManualFollow(body, extractManualInjectionMeta(body)),
      };
    } catch (err) {
      return replyWithInputError(reply, err);
    }
  });

  app.post('/api/test/intake/like', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      return {
        ok: true,
        result: await opts.tiktok.injectManualLike(body, extractManualInjectionMeta(body)),
      };
    } catch (err) {
      return replyWithInputError(reply, err);
    }
  });

  app.post('/api/system/panic-reset', async (req, reply) => {
    const result = await opts.panicReset();
    const acceptsHtml = typeof req.headers.accept === 'string'
      && req.headers.accept.includes('text/html');
    if (acceptsHtml) {
      reply.redirect('/');
    }
    return result;
  });

  return app;
}

function extractManualInjectionMeta(body: Record<string, unknown>): {
  correlationId?: string;
  causationId?: string;
  actorUserId?: number | null;
  sessionId?: number | null;
} {
  return {
    ...(typeof body.correlationId === 'string' && body.correlationId.trim().length > 0
      ? { correlationId: body.correlationId.trim() }
      : {}),
    ...(typeof body.causationId === 'string' && body.causationId.trim().length > 0
      ? { causationId: body.causationId.trim() }
      : {}),
    ...(typeof body.actorUserId === 'number' ? { actorUserId: body.actorUserId } : {}),
    ...(typeof body.sessionId === 'number' ? { sessionId: body.sessionId } : {}),
  };
}

function replyWithInputError(reply: FastifyReply, err: unknown) {
  const message = err instanceof Error ? err.message : 'unknown input error';
  reply.code(err instanceof IntakeValidationError ? 400 : 500);
  return {
    ok: false,
    code: err instanceof IntakeValidationError ? 'bad_request' : 'internal_error',
    message,
  };
}

function collectStatusMessages(
  preflight: PreflightReport,
  status: 'warn' | 'fail'
): string[] {
  const messages = new Set<string>();
  for (const check of preflight.checks) {
    if (check.status === status) {
      messages.add(`${check.id}: ${check.message}`);
    }
  }
  for (const capability of preflight.capabilities) {
    if (capability.status === status) {
      messages.add(
        `${capability.id}: ${
          capability.blockers?.length ? capability.blockers.join('; ') : capability.message
        }`
      );
    }
  }
  return [...messages];
}

function listCorrelationEvents(
  db: ModuleContext['db'],
  correlationId: string
): Array<{
  id: number;
  ts: number;
  level: string;
  module: string;
  event: string;
  actorUserId: number | null;
  envelope: Record<string, unknown> | null;
}> {
  const rows = db
    .prepare<
      [number],
      {
        id: number;
        ts: number;
        level: string;
        module: string;
        event: string;
        data_json: string | null;
        actor_user_id: number | null;
      }
    >('SELECT * FROM event_logs ORDER BY id DESC LIMIT ?')
    .all(1000)
    .reverse();

  return rows
    .map((row) => ({
      id: row.id,
      ts: row.ts,
      level: row.level,
      module: row.module,
      event: row.event,
      actorUserId: row.actor_user_id,
      envelope: parseMaybeJson(row.data_json),
    }))
    .filter((row) => row.envelope?.correlationId === correlationId);
}

function parseMaybeJson(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { value: parsed };
  } catch {
    return { raw };
  }
}

function clampNumber(
  raw: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  const numeric =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim().length > 0
        ? Number(raw)
        : fallback;
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(min, Math.min(max, numeric));
}

function readNestedValue(body: Record<string, unknown>, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>((current, segment) => {
      if (!current || typeof current !== 'object' || Array.isArray(current)) {
        return undefined;
      }
      return (current as Record<string, unknown>)[segment];
    }, body);
}

function normalizeRehearsalViewer(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      platformUserId: 'rehearsal-viewer-1',
      displayName: 'Rehearsal Viewer',
      username: 'rehearsalviewer',
    };
  }
  const body = raw as Record<string, unknown>;
  return {
    ...(typeof body.platformUserId === 'string' && body.platformUserId.trim().length > 0
      ? { platformUserId: body.platformUserId.trim() }
      : { platformUserId: 'rehearsal-viewer-1' }),
    ...(typeof body.displayName === 'string' && body.displayName.trim().length > 0
      ? { displayName: body.displayName.trim() }
      : { displayName: 'Rehearsal Viewer' }),
    ...(typeof body.username === 'string' && body.username.trim().length > 0
      ? { username: body.username.trim() }
      : { username: 'rehearsalviewer' }),
  };
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function booleanDetail(
  health: ConnectorHealth | null,
  key: string
): boolean {
  return health?.details?.[key] === true;
}

function numericDetail(
  health: ConnectorHealth | null,
  key: string
): number {
  const value = health?.details?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function stringDetail(
  health: ConnectorHealth | null,
  key: string
): string | null {
  const value = health?.details?.[key];
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function asRecord(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      ([, entryValue]) => typeof entryValue === 'number' && Number.isFinite(entryValue)
    )
  );
}

function describeConnectorMode(health: ConnectorHealth | null): 'disabled' | 'dry-run' | 'live' {
  if (!health || health.status === 'stopped') {
    return 'disabled';
  }
  return health.details?.dryRun === true ? 'dry-run' : 'live';
}

function describeSerialMode(health: ConnectorHealth | null): 'disabled' | 'dry-run' | 'live' {
  if (!health || health.status === 'stopped' || health.details?.enabled === false) {
    return 'disabled';
  }
  return health.details?.dryRun === true ? 'dry-run' : 'live';
}

function connectorReadyForRehearsal(health: ConnectorHealth | null): boolean {
  if (!health || health.status === 'stopped') {
    return false;
  }
  if (health.details?.dryRun === true) {
    return true;
  }
  return health.details?.liveReady === true && health.status === 'healthy';
}

function rowToCamel(r: Record<string, unknown>): WalkonNomination {
  return {
    id: r.id as number,
    targetUserId: r.target_user_id as number,
    nominatorUserId: r.nominator_user_id as number,
    songTitle: r.song_title as string,
    artist: (r.artist as string | null) ?? null,
    link: r.link as string,
    clipStartSeconds: r.clip_start_seconds as number,
    clipEndSeconds: r.clip_end_seconds as number,
    reason: (r.reason as string | null) ?? null,
    status: r.status as NominationStatus,
    yesVotes: r.yes_votes as number,
    noVotes: r.no_votes as number,
    rejectedReason: (r.rejected_reason as string | null) ?? null,
    audioFilename: (r.audio_filename as string | null) ?? null,
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number,
  };
}
