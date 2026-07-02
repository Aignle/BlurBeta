import { access, constants, mkdir, writeFile, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { AgentClient, ConnectorHealth, DbClient } from '@sie/core';
import type { CurseModuleDiagnostics } from '@sie/module-curse';
import {
  AGENT_CALLBACK_EVENT_SCHEMA_VERSION,
  AGENT_PROTOCOL_VERSION,
  AGENT_SUPPORTED_PLAYBACK_ACK_STATES,
  createEngineEvent,
  eventSource,
  type EngineEvent,
} from '@sie/shared';

export interface PreflightCheck {
  id: string;
  status: 'pass' | 'warn' | 'fail';
  message: string;
  details?: Record<string, unknown>;
}

export interface PreflightCapability {
  id:
    | 'walkonAudioTesting'
    | 'dryRunConnectorTesting'
    | 'realObsUse'
    | 'realOverlayUse'
    | 'realSerialUse'
    | 'realTiktokIntake'
    | 'fixtureTiktokIntake'
    | 'manualIntakeTesting'
    | 'curseManualTesting'
    | 'curseFixtureTesting'
    | 'curseLiveTikTokUse';
  status: 'pass' | 'warn' | 'fail';
  safe: boolean;
  message: string;
  blockers?: string[];
  details?: Record<string, unknown>;
}

export interface PreflightReport {
  ranAt: string;
  checks: PreflightCheck[];
  capabilities: PreflightCapability[];
  summary: {
    pass: number;
    warn: number;
    fail: number;
  };
}

export interface PreflightEnvCheck {
  name: string;
  present: boolean;
  placeholder?: boolean;
  requiredFor?: string;
  valuePreview?: string;
}

export async function runPreflightChecks(opts: {
  db: DbClient;
  dbPath: string;
  backupDir: string;
  logsDir: string;
  liveMode: boolean;
  agent: AgentClient;
  connectorHealth: () => ConnectorHealth[];
  expectedMigrationIds: readonly string[];
  envChecks?: readonly PreflightEnvCheck[];
  callbackProbe?: () => Promise<boolean>;
}): Promise<PreflightReport> {
  const checks: PreflightCheck[] = [];
  const now = new Date().toISOString();

  checks.push({
    id: 'engine.status',
    status: 'pass',
    message: opts.liveMode
      ? 'engine running in live mode'
      : 'engine running in non-live mode',
    details: { liveMode: opts.liveMode },
  });

  checks.push(checkDatabaseReachable(opts.db));
  checks.push(checkMigrationStatus(opts.db, opts.expectedMigrationIds));
  checks.push(checkIdempotencyStorage(opts.db));
  checks.push(await checkWritable('db.pathWritable', dirname(resolve(opts.dbPath))));
  checks.push(await checkWritable('logs.writable', resolve(opts.logsDir)));
  checks.push(await checkWritable('backup.writable', resolve(opts.backupDir)));

  if (opts.envChecks?.length) {
    const missing = opts.envChecks.filter((check) => !check.present);
    const placeholders = opts.envChecks.filter(
      (check) => check.present && check.placeholder
    );
    checks.push({
      id: 'env.configuration',
      status: missing.length > 0 ? 'fail' : placeholders.length > 0 ? 'warn' : 'pass',
      message:
        missing.length > 0
          ? 'required environment values are missing'
          : placeholders.length > 0
            ? 'environment contains placeholder values'
            : 'environment values required for this engine profile are present',
      details: {
        missing: missing.map((item) => ({
          name: item.name,
          requiredFor: item.requiredFor,
        })),
        placeholders: placeholders.map((item) => ({
          name: item.name,
          requiredFor: item.requiredFor,
          valuePreview: item.valuePreview,
        })),
      },
    });
  }

  let agentInfo: Awaited<ReturnType<AgentClient['pingInfo']>> = null;
  try {
    agentInfo = await opts.agent.pingInfo();
  } catch {
    agentInfo = null;
  }

  checks.push({
    id: 'agent.reachable',
    status: agentInfo ? 'pass' : 'fail',
    message: agentInfo
      ? 'agent reachable and shared secret accepted'
      : 'agent unreachable or shared secret rejected',
    details: agentInfo ?? undefined,
  });

  const agentCompatibility = evaluateAgentCompatibility(agentInfo);
  checks.push({
    id: 'agent.compatibility',
    status: agentCompatibility.status,
    message: agentCompatibility.message,
    details: agentCompatibility.details,
  });

  let agentStatus: Awaited<ReturnType<AgentClient['status']>> = null;
  try {
    agentStatus = await opts.agent.status();
  } catch (err) {
    checks.push({
      id: 'agent.status',
      status: 'warn',
      message: 'agent status probe failed',
      details: { error: (err as Error).message },
    });
  }
  if (!checks.some((check) => check.id === 'agent.status')) {
    checks.push({
      id: 'agent.status',
      status: agentStatus ? 'pass' : 'warn',
      message: agentStatus ? 'agent status available' : 'agent status unavailable',
      details: agentStatus ?? undefined,
    });
  }

  let callbackOk: boolean | null = null;
  if (opts.callbackProbe) {
    try {
      callbackOk = await opts.callbackProbe();
    } catch (err) {
      callbackOk = false;
      checks.push({
        id: 'agent.callback',
        status: 'warn',
        message: 'agent callback route probe threw an error',
        details: { error: (err as Error).message },
      });
    }
    if (!checks.some((check) => check.id === 'agent.callback')) {
      checks.push({
        id: 'agent.callback',
        status: callbackOk ? 'pass' : 'warn',
        message: callbackOk
          ? 'engine callback route accepted a signed probe event'
          : 'engine callback route probe failed',
      });
    }
  }

  const connectorHealth = opts.connectorHealth();
  for (const health of connectorHealth) {
    checks.push(describeConnectorHealth(health));
  }

  const capabilities = buildCapabilities({
    liveMode: opts.liveMode,
    agentReachable: !!agentInfo,
    agentCompatible: agentCompatibility.status === 'pass',
    callbackOk,
    connectorHealth,
  });

  const summary = checks.reduce(
    (acc, check) => {
      acc[check.status] += 1;
      return acc;
    },
    { pass: 0, warn: 0, fail: 0 }
  );

  return {
    ranAt: now,
    checks,
    capabilities,
    summary,
  };
}

export function createPreflightProbeEvent(): EngineEvent {
  return createEngineEvent({
    type: 'playback.completed',
    source: eventSource('system', 'preflight.probe'),
    correlationId: 'preflight-probe',
    moduleId: 'engine',
    connectorId: 'agent-audio',
    payload: {
      playbackId: 'preflight-probe',
      filename: '__preflight__',
      completedAt: Math.floor(Date.now() / 1000),
    },
  });
}

function checkDatabaseReachable(db: DbClient): PreflightCheck {
  try {
    const row = db.prepare<[], { ok: number }>('SELECT 1 AS ok').get();
    return {
      id: 'db.reachable',
      status: row?.ok === 1 ? 'pass' : 'fail',
      message: row?.ok === 1 ? 'SQLite database reachable' : 'SQLite database probe returned no result',
    };
  } catch (err) {
    return {
      id: 'db.reachable',
      status: 'fail',
      message: 'SQLite database probe failed',
      details: { error: (err as Error).message },
    };
  }
}

function checkIdempotencyStorage(db: DbClient): PreflightCheck {
  try {
    const row = db
      .prepare<[], { name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'idempotency_keys'"
      )
      .get();
    return {
      id: 'runtime.idempotencyStorage',
      status: row?.name === 'idempotency_keys' ? 'pass' : 'fail',
      message:
        row?.name === 'idempotency_keys'
          ? 'idempotency storage table is available'
          : 'idempotency storage table is missing',
    };
  } catch (err) {
    return {
      id: 'runtime.idempotencyStorage',
      status: 'fail',
      message: 'could not verify idempotency storage',
      details: { error: (err as Error).message },
    };
  }
}

function checkMigrationStatus(
  db: DbClient,
  expectedMigrationIds: readonly string[]
): PreflightCheck {
  try {
    const appliedRows = db
      .prepare<[], { id: string }>('SELECT id FROM schema_migrations ORDER BY id ASC')
      .all();
    const applied = new Set(appliedRows.map((row) => row.id));
    const missing = expectedMigrationIds.filter((id) => !applied.has(id));
    return {
      id: 'db.migrations',
      status: missing.length === 0 ? 'pass' : 'fail',
      message:
        missing.length === 0
          ? 'schema migrations current'
          : 'schema migrations missing from database',
      details: {
        expectedCount: expectedMigrationIds.length,
        appliedCount: appliedRows.length,
        missing,
      },
    };
  } catch (err) {
    return {
      id: 'db.migrations',
      status: 'fail',
      message: 'could not inspect schema_migrations',
      details: { error: (err as Error).message },
    };
  }
}

function evaluateAgentCompatibility(
  agentInfo: Awaited<ReturnType<AgentClient['pingInfo']>>
): {
  status: PreflightCheck['status'];
  message: string;
  details: Record<string, unknown>;
} {
  if (!agentInfo) {
    return {
      status: 'fail',
      message: 'agent compatibility unknown because agent is unreachable',
      details: {
        expectedProtocolVersion: AGENT_PROTOCOL_VERSION,
        expectedCallbackEventSchemaVersion: AGENT_CALLBACK_EVENT_SCHEMA_VERSION,
        expectedPlaybackAckStates: [...AGENT_SUPPORTED_PLAYBACK_ACK_STATES],
      },
    };
  }

  const supportedStates = new Set(agentInfo.supportedPlaybackAckStates);
  const missingAckStates = AGENT_SUPPORTED_PLAYBACK_ACK_STATES.filter(
    (state) => !supportedStates.has(state)
  );
  const protocolMatches = agentInfo.protocolVersion === AGENT_PROTOCOL_VERSION;
  const callbackMatches =
    agentInfo.callbackEventSchemaVersion === AGENT_CALLBACK_EVENT_SCHEMA_VERSION;
  const compatible = protocolMatches && callbackMatches && missingAckStates.length === 0;

  return {
    status: compatible ? 'pass' : 'fail',
    message: compatible
      ? 'agent protocol is compatible with engine expectations'
      : 'agent protocol is incompatible with engine expectations',
    details: {
      expectedProtocolVersion: AGENT_PROTOCOL_VERSION,
      actualProtocolVersion: agentInfo.protocolVersion,
      expectedCallbackEventSchemaVersion: AGENT_CALLBACK_EVENT_SCHEMA_VERSION,
      actualCallbackEventSchemaVersion: agentInfo.callbackEventSchemaVersion,
      expectedPlaybackAckStates: [...AGENT_SUPPORTED_PLAYBACK_ACK_STATES],
      actualPlaybackAckStates: [...agentInfo.supportedPlaybackAckStates],
      missingPlaybackAckStates: missingAckStates,
      version: agentInfo.version,
    },
  };
}

function describeConnectorHealth(health: ConnectorHealth): PreflightCheck {
  const details = health.details ?? {};
  const stubbed = details.stubbed === true;
  const liveReady = details.liveReady === true;
  const dryRun = details.dryRun === true;
  const connectiveStatus =
    health.status === 'failed' || health.status === 'disconnected'
      ? 'fail'
      : health.status === 'degraded' || health.status === 'starting'
        ? 'warn'
        : health.status === 'stopped'
          ? 'warn'
          : 'pass';
  const status =
    connectiveStatus === 'pass' && (stubbed || !liveReady) ? 'warn' : connectiveStatus;
  const posture =
    health.status === 'stopped'
      ? 'disabled or stopped'
      : dryRun
        ? 'available in dry-run only'
        : stubbed
        ? 'available only as a dry-run/skeleton connector'
        : liveReady
          ? 'live-ready'
          : 'not live-ready';
  return {
    id: `connector.${health.connectorId}`,
    status,
    message: `${health.connectorId} is ${health.status}; ${posture}`,
    details: {
      since: health.since,
      message: health.message,
      ...details,
    },
  };
}

function buildCapabilities(opts: {
  liveMode: boolean;
  agentReachable: boolean;
  agentCompatible: boolean;
  callbackOk: boolean | null;
  connectorHealth: ConnectorHealth[];
}): PreflightCapability[] {
  const byId = new Map(opts.connectorHealth.map((health) => [health.connectorId, health]));
  const agentAudio = byId.get('agent-audio');
  const obs = byId.get('obs');
  const overlay = byId.get('overlay-tcp');
  const serial = byId.get('serial');
  const tiktok = byId.get('tiktok');

  return [
    capabilityFromChecks(
      'walkonAudioTesting',
      [
        opts.agentReachable ? null : 'agent is unreachable',
        opts.agentCompatible ? null : 'agent protocol compatibility failed',
        agentAudio && isHealthyLiveConnector(agentAudio)
          ? null
          : 'agent-audio connector is not healthy/live-ready',
        opts.callbackOk === false ? 'engine callback route probe failed' : null,
      ],
      'walk-on audio testing is ready',
      opts.callbackOk === false
        ? 'walk-on audio can play, but playback completion telemetry is degraded'
        : 'walk-on audio testing is blocked'
    ),
    capabilityFromChecks(
      'dryRunConnectorTesting',
      [
        connectorAllowsDryRunTesting(obs) ? null : 'OBS connector is not in a safe dry-run posture',
        connectorAllowsDryRunTesting(overlay)
          ? null
          : 'overlay connector is not in a safe dry-run posture',
        connectorAllowsDryRunTesting(serial)
          ? null
          : 'serial connector is not in a safe dry-run posture',
      ],
      'dry-run connector testing is safe',
      'dry-run connector testing needs connector configuration fixes'
    ),
    capabilityFromChecks(
      'realObsUse',
      [isHealthyLiveConnector(obs) ? null : liveConnectorBlocker('OBS', obs)],
      'real OBS use is ready',
      'real OBS use is not ready'
    ),
    overlayCapability(overlay),
    serialCapability(serial),
    ...tiktokCapabilities(tiktok, true),
  ];
}

function overlayCapability(health?: ConnectorHealth): PreflightCapability {
  if (!health) {
    return {
      id: 'realOverlayUse',
      status: 'fail',
      safe: false,
      message: 'real overlay TCP use is not ready',
      blockers: ['overlay TCP connector is not registered'],
    };
  }
  const details = health.details ?? {};
  const liveReady =
    details.liveReady === true &&
    details.dryRun !== true &&
    details.stubbed !== true;
  if (!liveReady) {
    return {
      id: 'realOverlayUse',
      status: 'fail',
      safe: false,
      message: 'real overlay TCP use is not ready',
      blockers: [liveConnectorBlocker('overlay TCP', health)],
      details: {
        connectedClients: details.connectedClients,
        listenerRunning: details.listenerRunning,
      },
    };
  }
  const clientCount =
    typeof details.connectedClients === 'number' ? details.connectedClients : 0;
  if (health.status === 'degraded') {
    return {
      id: 'realOverlayUse',
      status: 'warn',
      safe: true,
      message: 'real overlay TCP use is available with warnings',
      blockers: ['overlay TCP connector is degraded'],
      details: {
        connectedClients: clientCount,
        listenerRunning: details.listenerRunning,
      },
    };
  }
  if (health.status !== 'healthy') {
    return {
      id: 'realOverlayUse',
      status: 'fail',
      safe: false,
      message: 'real overlay TCP use is not ready',
      blockers: [liveConnectorBlocker('overlay TCP', health)],
      details: {
        connectedClients: clientCount,
        listenerRunning: details.listenerRunning,
      },
    };
  }
  return {
    id: 'realOverlayUse',
    status: 'pass',
    safe: true,
    message:
      clientCount > 0
        ? 'real overlay TCP use is ready'
        : 'real overlay TCP use is ready (no clients connected yet)',
    details: {
      connectedClients: clientCount,
      listenerRunning: details.listenerRunning,
    },
  };
}

function serialCapability(health?: ConnectorHealth): PreflightCapability {
  if (!health) {
    return {
      id: 'realSerialUse',
      status: 'fail',
      safe: false,
      message: 'real serial hardware use is not ready',
      blockers: ['serial connector is not registered'],
    };
  }
  const details = health.details ?? {};
  const liveReady =
    details.liveReady === true &&
    details.dryRun !== true &&
    details.stubbed !== true;
  const resetAvailable = details.resetAvailable === true;
  const handshakeReady = details.handshakeStatus === 'ready';
  const portOpen = details.portOpen === true;
  if (!liveReady || !resetAvailable || !handshakeReady || !portOpen) {
    const blockers = [
      !liveReady ? liveConnectorBlocker('serial', health) : null,
      !portOpen ? 'serial port is not open' : null,
      !handshakeReady ? 'serial handshake is not complete' : null,
      !resetAvailable ? 'serial reset is not available on the connected device' : null,
    ].filter((blocker): blocker is string => blocker != null);
    return {
      id: 'realSerialUse',
      status: 'fail',
      safe: false,
      message: 'real serial hardware use is not ready',
      blockers,
      details: {
        port: details.port,
        baudRate: details.baudRate,
        deviceId: details.deviceId,
        queueDepth: details.queueDepth,
        pendingCommandCount: details.pendingCommandCount,
      },
    };
  }
  if (health.status !== 'healthy') {
    return {
      id: 'realSerialUse',
      status: 'fail',
      safe: false,
      message: 'real serial hardware use is not ready',
      blockers: [liveConnectorBlocker('serial', health)],
      details: {
        port: details.port,
        deviceId: details.deviceId,
      },
    };
  }
  return {
    id: 'realSerialUse',
    status: 'pass',
    safe: true,
    message: 'real serial hardware use is ready',
    details: {
      port: details.port,
      baudRate: details.baudRate,
      deviceId: details.deviceId,
      queueDepth: details.queueDepth,
      pendingCommandCount: details.pendingCommandCount,
      resetAvailable: details.resetAvailable,
    },
  };
}

function tiktokCapabilities(
  health: ConnectorHealth | undefined,
  idempotencyStorageReady: boolean
): PreflightCapability[] {
  if (!health) {
    return [
      {
        id: 'realTiktokIntake',
        status: 'fail',
        safe: false,
        message: 'real TikTok LIVE intake is not ready',
        blockers: ['TikTok connector is not registered'],
      },
      {
        id: 'fixtureTiktokIntake',
        status: 'fail',
        safe: false,
        message: 'TikTok fixture replay is not ready',
        blockers: ['TikTok connector is not registered'],
      },
      {
        id: 'manualIntakeTesting',
        status: 'fail',
        safe: false,
        message: 'manual intake testing is not ready',
        blockers: ['TikTok connector is not registered'],
      },
    ];
  }

  const details = health.details ?? {};
  const mode = typeof details.mode === 'string' ? details.mode : 'disabled';
  const connected = details.connected === true;
  const fixtureReplayAvailable = details.fixtureReplayAvailable === true;
  const manualInjectionAvailable = details.manualInjectionAvailable === true;
  const rawEventLogging = details.rawEventLogging === true;
  const liveReady =
    details.liveReady === true &&
    details.liveModeSupported === true &&
    details.stubbed !== true &&
    details.dryRun !== true &&
    connected;

  return [
    {
      id: 'realTiktokIntake',
      status:
        liveReady && idempotencyStorageReady && health.status === 'healthy' && mode === 'live'
          ? 'pass'
          : 'fail',
      safe:
        liveReady && idempotencyStorageReady && health.status === 'healthy' && mode === 'live',
      message:
        liveReady && idempotencyStorageReady && health.status === 'healthy' && mode === 'live'
          ? 'real TikTok LIVE intake is ready'
          : 'real TikTok LIVE intake is not ready',
      blockers: [
        mode !== 'live' ? `TikTok connector mode is ${mode}` : null,
        !connected ? 'TikTok live transport is not connected' : null,
        details.liveModeSupported !== true
          ? 'TikTok live transport adapter is not installed in this build'
          : null,
        !idempotencyStorageReady ? 'idempotency storage is not available' : null,
        health.status !== 'healthy' ? `TikTok connector is ${health.status}` : null,
      ].filter((blocker): blocker is string => blocker != null),
      details: {
        mode,
        username: details.username,
        connected,
        rawEventLogging,
        duplicateSuppressedCount: details.duplicateSuppressedCount,
      },
    },
    {
      id: 'fixtureTiktokIntake',
      status: fixtureReplayAvailable && mode !== 'disabled' ? 'pass' : 'fail',
      safe: fixtureReplayAvailable && mode !== 'disabled',
      message:
        fixtureReplayAvailable && mode !== 'disabled'
          ? 'TikTok fixture replay is ready'
          : 'TikTok fixture replay is not ready',
      blockers: [
        mode === 'disabled' ? 'TikTok connector is disabled' : null,
        !fixtureReplayAvailable ? 'fixture replay is not available' : null,
        !idempotencyStorageReady ? 'idempotency storage is not available' : null,
      ].filter((blocker): blocker is string => blocker != null),
      details: {
        mode,
        rawEventLogging,
        fixtureReplayAvailable,
      },
    },
    {
      id: 'manualIntakeTesting',
      status:
        manualInjectionAvailable && mode !== 'disabled' && idempotencyStorageReady
          ? 'pass'
          : 'fail',
      safe:
        manualInjectionAvailable && mode !== 'disabled' && idempotencyStorageReady,
      message:
        manualInjectionAvailable && mode !== 'disabled' && idempotencyStorageReady
          ? 'manual intake testing is ready'
          : 'manual intake testing is not ready',
      blockers: [
        mode === 'disabled' ? 'TikTok connector is disabled' : null,
        !manualInjectionAvailable ? 'manual injection routes are not available' : null,
        !idempotencyStorageReady ? 'idempotency storage is not available' : null,
      ].filter((blocker): blocker is string => blocker != null),
      details: {
        mode,
        rawEventLogging,
        manualInjectionAvailable,
        duplicateSuppressedCount: details.duplicateSuppressedCount,
      },
    },
  ];
}

export function buildCursePreflightAdditions(
  diagnostics: CurseModuleDiagnostics | null,
  capabilities: readonly PreflightCapability[]
): {
  checks: PreflightCheck[];
  capabilities: PreflightCapability[];
} {
  if (!diagnostics) {
    return {
      checks: [],
      capabilities: [
        {
          id: 'curseManualTesting',
          status: 'fail',
          safe: false,
          message: 'curse manual testing is not ready',
          blockers: ['curse module is not loaded'],
        },
        {
          id: 'curseFixtureTesting',
          status: 'fail',
          safe: false,
          message: 'curse fixture testing is not ready',
          blockers: ['curse module is not loaded'],
        },
        {
          id: 'curseLiveTikTokUse',
          status: 'fail',
          safe: false,
          message: 'curse live TikTok use is not ready',
          blockers: ['curse module is not loaded'],
        },
      ],
    };
  }

  const capabilityMap = new Map(capabilities.map((item) => [item.id, item]));
  const configuredOutputBlockers = [
    diagnostics.configuredOutputs.overlay && capabilityMap.get('realOverlayUse')?.safe !== true
      ? 'overlay output is enabled but not ready'
      : null,
    diagnostics.configuredOutputs.obs && capabilityMap.get('realObsUse')?.safe !== true
      ? 'OBS output is enabled but not ready'
      : null,
    diagnostics.configuredOutputs.serial && capabilityMap.get('realSerialUse')?.safe !== true
      ? 'serial output is enabled but not ready'
      : null,
    diagnostics.configuredOutputs.audio && capabilityMap.get('walkonAudioTesting')?.safe !== true
      ? 'audio output is enabled but agent audio is not ready'
      : null,
  ].filter((blocker): blocker is string => blocker != null);

  const check: PreflightCheck = {
    id: 'curse.config',
    status:
      !diagnostics.enabled
        ? 'warn'
        : diagnostics.configValid
          ? 'pass'
          : 'fail',
    message:
      !diagnostics.enabled
        ? 'curse module is disabled'
        : diagnostics.configValid
          ? 'curse module configuration is valid'
          : 'curse module configuration is invalid',
    details: {
      ...diagnostics,
    },
  };

  const sharedBlockers = [
    !diagnostics.enabled ? 'curse module is disabled' : null,
    !diagnostics.configValid ? 'curse module configuration is invalid' : null,
    ...diagnostics.configErrors,
    ...configuredOutputBlockers,
  ].filter((blocker): blocker is string => blocker != null);

  return {
    checks: [check],
    capabilities: [
      capabilityWithBase(
        'curseManualTesting',
        capabilityMap.get('manualIntakeTesting'),
        sharedBlockers,
        'curse manual testing is ready',
        'curse manual testing is not ready'
      ),
      capabilityWithBase(
        'curseFixtureTesting',
        capabilityMap.get('fixtureTiktokIntake'),
        sharedBlockers,
        'curse fixture testing is ready',
        'curse fixture testing is not ready'
      ),
      capabilityWithBase(
        'curseLiveTikTokUse',
        capabilityMap.get('realTiktokIntake'),
        [
          ...sharedBlockers,
          !diagnostics.liveTikTokGate.configAllowsInput
            ? 'CURSE_ALLOW_LIVE_TIKTOK_INPUT is disabled'
            : null,
        ].filter((blocker): blocker is string => blocker != null),
        'curse live TikTok use is ready',
        'curse live TikTok use is not ready'
      ),
    ],
  };
}

function capabilityFromChecks(
  id: PreflightCapability['id'],
  blockers: Array<string | null>,
  successMessage: string,
  failureMessage: string
): PreflightCapability {
  const activeBlockers = blockers.filter((blocker): blocker is string => blocker != null);
  const safe = activeBlockers.length === 0;
  const warningOnly =
    id === 'walkonAudioTesting' &&
    activeBlockers.length === 1 &&
    activeBlockers[0] === 'engine callback route probe failed';

  return {
    id,
    status: safe ? 'pass' : warningOnly ? 'warn' : 'fail',
    safe: safe || warningOnly,
    message: safe ? successMessage : warningOnly ? 'walk-on audio testing is usable with telemetry warnings' : failureMessage,
    ...(activeBlockers.length > 0 ? { blockers: activeBlockers } : {}),
  };
}

function capabilityWithBase(
  id: PreflightCapability['id'],
  base: PreflightCapability | undefined,
  extraBlockers: readonly string[],
  successMessage: string,
  failureMessage: string
): PreflightCapability {
  const blockers = [
    ...(base?.safe === false ? base.blockers ?? [base.message] : []),
    ...extraBlockers,
  ];
  const uniqueBlockers = [...new Set(blockers)];
  const safe = uniqueBlockers.length === 0;
  return {
    id,
    status: safe ? 'pass' : 'fail',
    safe,
    message: safe ? successMessage : failureMessage,
    ...(uniqueBlockers.length > 0 ? { blockers: uniqueBlockers } : {}),
  };
}

function isHealthyLiveConnector(health?: ConnectorHealth): boolean {
  if (!health) return false;
  if (health.status !== 'healthy') return false;
  const details = health.details ?? {};
  return details.stubbed !== true && details.liveReady === true;
}

function connectorAllowsDryRunTesting(health?: ConnectorHealth): boolean {
  if (!health) return true;
  if (health.status === 'stopped') return true;
  const details = health.details ?? {};
  return (
    (health.status === 'healthy' || health.status === 'degraded') &&
    (details.liveReady === true || details.dryRun === true || details.stubbed === true)
  );
}

function liveConnectorBlocker(label: string, health?: ConnectorHealth): string {
  if (!health) return `${label} connector is not registered`;
  const details = health.details ?? {};
  if (details.dryRun === true) {
    return `${label} connector is in dry-run mode only`;
  }
  if (details.stubbed === true) {
    return `${label} connector is a skeleton connector only`;
  }
  if (health.status !== 'healthy') {
    return `${label} connector is ${health.status}`;
  }
  return `${label} connector is not live-ready`;
}

async function checkWritable(id: string, dirPath: string): Promise<PreflightCheck> {
  try {
    await mkdir(dirPath, { recursive: true });
    await access(dirPath, constants.W_OK);
    const probe = resolve(dirPath, `.codex-preflight-${Date.now()}.tmp`);
    await writeFile(probe, 'ok', 'utf8');
    await unlink(probe);
    return {
      id,
      status: 'pass',
      message: `${dirPath} is writable`,
    };
  } catch (err) {
    return {
      id,
      status: 'fail',
      message: `${dirPath} is not writable`,
      details: { error: (err as Error).message },
    };
  }
}
