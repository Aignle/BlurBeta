import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import type { CurseModuleDiagnostics } from '@sie/module-curse';
import { getLogger, type AgentClient, type ConnectorHealth } from '@sie/core';
import { BetterSqliteClient, applyMigrations, getCoreMigrations } from '@sie/db';
import { buildCursePreflightAdditions, runPreflightChecks } from './preflight.js';

describe('runPreflightChecks OBS readiness', () => {
  const tempDirs: string[] = [];
  const dbs: BetterSqliteClient[] = [];

  afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('reports OBS dry-run as not live-ready and realObsUse as unsafe', async () => {
    const { db, dir } = createDbFixture(tempDirs, dbs);
    const report = await runPreflightChecks({
      db,
      dbPath: join(dir, 'engine.sqlite'),
      backupDir: join(dir, 'backups'),
      logsDir: join(dir, 'logs'),
      liveMode: false,
      agent: healthyAgent(),
      connectorHealth: () => [
        obsHealth({
          status: 'healthy',
          details: {
            enabled: true,
            dryRun: true,
            liveReady: false,
            stubbed: false,
            url: 'ws://127.0.0.1:4455',
            passwordConfigured: true,
            supportedEffectKinds: ['obs.sceneItem.setVisible', 'obs.sourceFilter.setEnabled'],
          },
        }),
      ],
      expectedMigrationIds: getCoreMigrations().map((migration) => migration.id),
      callbackProbe: async () => true,
    });

    const connectorCheck = report.checks.find((check) => check.id === 'connector.obs');
    const capability = report.capabilities.find((item) => item.id === 'realObsUse');

    expect(connectorCheck?.status).toBe('warn');
    expect(connectorCheck?.details?.dryRun).toBe(true);
    expect(capability?.safe).toBe(false);
    expect(capability?.status).toBe('fail');
  });

  it('reports OBS live-ready as safe for real OBS use', async () => {
    const { db, dir } = createDbFixture(tempDirs, dbs);
    const report = await runPreflightChecks({
      db,
      dbPath: join(dir, 'engine.sqlite'),
      backupDir: join(dir, 'backups'),
      logsDir: join(dir, 'logs'),
      liveMode: true,
      agent: healthyAgent(),
      connectorHealth: () => [
        obsHealth({
          status: 'healthy',
          details: {
            enabled: true,
            dryRun: false,
            liveReady: true,
            stubbed: false,
            url: 'ws://127.0.0.1:4455',
            passwordConfigured: true,
            supportedEffectKinds: ['obs.sceneItem.setVisible', 'obs.sourceFilter.setEnabled'],
          },
        }),
      ],
      expectedMigrationIds: getCoreMigrations().map((migration) => migration.id),
      callbackProbe: async () => true,
    });

    const connectorCheck = report.checks.find((check) => check.id === 'connector.obs');
    const capability = report.capabilities.find((item) => item.id === 'realObsUse');

    expect(connectorCheck?.status).toBe('pass');
    expect(capability?.safe).toBe(true);
    expect(capability?.status).toBe('pass');
  });
});

describe('runPreflightChecks overlay readiness', () => {
  const tempDirs: string[] = [];
  const dbs: BetterSqliteClient[] = [];

  afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('reports overlay dry-run as not live-ready and realOverlayUse as unsafe', async () => {
    const { db, dir } = createDbFixture(tempDirs, dbs);
    const report = await runPreflightChecks({
      db,
      dbPath: join(dir, 'engine.sqlite'),
      backupDir: join(dir, 'backups'),
      logsDir: join(dir, 'logs'),
      liveMode: false,
      agent: healthyAgent(),
      connectorHealth: () => [
        overlayHealth({
          status: 'healthy',
          details: {
            enabled: true,
            dryRun: true,
            liveReady: false,
            stubbed: false,
            host: '127.0.0.1',
            configuredPort: 4510,
            listeningPort: null,
            connectedClients: 0,
            listenerRunning: false,
          },
        }),
      ],
      expectedMigrationIds: getCoreMigrations().map((migration) => migration.id),
      callbackProbe: async () => true,
    });

    const connectorCheck = report.checks.find(
      (check) => check.id === 'connector.overlay-tcp'
    );
    const capability = report.capabilities.find((item) => item.id === 'realOverlayUse');

    expect(connectorCheck?.status).toBe('warn');
    expect(connectorCheck?.details?.dryRun).toBe(true);
    expect(capability?.safe).toBe(false);
    expect(capability?.status).toBe('fail');
  });

  it('reports overlay listener as safe even with zero clients connected', async () => {
    const { db, dir } = createDbFixture(tempDirs, dbs);
    const report = await runPreflightChecks({
      db,
      dbPath: join(dir, 'engine.sqlite'),
      backupDir: join(dir, 'backups'),
      logsDir: join(dir, 'logs'),
      liveMode: true,
      agent: healthyAgent(),
      connectorHealth: () => [
        overlayHealth({
          status: 'healthy',
          details: {
            enabled: true,
            dryRun: false,
            liveReady: true,
            stubbed: false,
            host: '127.0.0.1',
            configuredPort: 4510,
            listeningPort: 4510,
            connectedClients: 0,
            listenerRunning: true,
          },
        }),
      ],
      expectedMigrationIds: getCoreMigrations().map((migration) => migration.id),
      callbackProbe: async () => true,
    });

    const capability = report.capabilities.find((item) => item.id === 'realOverlayUse');
    expect(capability?.safe).toBe(true);
    expect(capability?.status).toBe('pass');
    expect(capability?.message).toContain('no clients connected');
  });
});

describe('runPreflightChecks serial readiness', () => {
  const tempDirs: string[] = [];
  const dbs: BetterSqliteClient[] = [];

  afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('reports serial dry-run as not live-ready and realSerialUse as unsafe', async () => {
    const { db, dir } = createDbFixture(tempDirs, dbs);
    const report = await runPreflightChecks({
      db,
      dbPath: join(dir, 'engine.sqlite'),
      backupDir: join(dir, 'backups'),
      logsDir: join(dir, 'logs'),
      liveMode: false,
      agent: healthyAgent(),
      connectorHealth: () => [
        serialHealth({
          status: 'healthy',
          details: {
            enabled: true,
            dryRun: true,
            liveReady: false,
            stubbed: false,
            port: 'COM3',
            baudRate: 115200,
            protocolVersion: 1,
            portOpen: false,
            handshakeStatus: 'idle',
            resetAvailable: false,
          },
        }),
      ],
      expectedMigrationIds: getCoreMigrations().map((migration) => migration.id),
      callbackProbe: async () => true,
    });

    const connectorCheck = report.checks.find((check) => check.id === 'connector.serial');
    const capability = report.capabilities.find((item) => item.id === 'realSerialUse');

    expect(connectorCheck?.status).toBe('warn');
    expect(connectorCheck?.details?.dryRun).toBe(true);
    expect(capability?.safe).toBe(false);
    expect(capability?.status).toBe('fail');
  });

  it('reports serial live-ready as safe for real hardware use', async () => {
    const { db, dir } = createDbFixture(tempDirs, dbs);
    const report = await runPreflightChecks({
      db,
      dbPath: join(dir, 'engine.sqlite'),
      backupDir: join(dir, 'backups'),
      logsDir: join(dir, 'logs'),
      liveMode: true,
      agent: healthyAgent(),
      connectorHealth: () => [
        serialHealth({
          status: 'healthy',
          details: {
            enabled: true,
            dryRun: false,
            liveReady: true,
            stubbed: false,
            port: 'COM3',
            baudRate: 115200,
            protocolVersion: 1,
            portOpen: true,
            handshakeStatus: 'ready',
            resetAvailable: true,
            deviceId: 'teensy-main',
            queueDepth: 0,
            pendingCommandCount: 0,
          },
        }),
      ],
      expectedMigrationIds: getCoreMigrations().map((migration) => migration.id),
      callbackProbe: async () => true,
    });

    const capability = report.capabilities.find((item) => item.id === 'realSerialUse');
    expect(capability?.safe).toBe(true);
    expect(capability?.status).toBe('pass');
  });
});

describe('runPreflightChecks TikTok readiness', () => {
  const tempDirs: string[] = [];
  const dbs: BetterSqliteClient[] = [];

  afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('reports manual and fixture intake as safe while live intake remains unsafe without a live adapter', async () => {
    const { db, dir } = createDbFixture(tempDirs, dbs);
    const report = await runPreflightChecks({
      db,
      dbPath: join(dir, 'engine.sqlite'),
      backupDir: join(dir, 'backups'),
      logsDir: join(dir, 'logs'),
      liveMode: false,
      agent: healthyAgent(),
      connectorHealth: () => [
        tiktokHealth({
          status: 'healthy',
          details: {
            enabled: true,
            mode: 'manual',
            connected: false,
            liveReady: false,
            liveModeSupported: false,
            fixtureReplayAvailable: true,
            manualInjectionAvailable: true,
            rawEventLogging: false,
            duplicateSuppressedCount: 0,
          },
        }),
      ],
      expectedMigrationIds: getCoreMigrations().map((migration) => migration.id),
      callbackProbe: async () => true,
    });

    expect(
      report.capabilities.find((item) => item.id === 'manualIntakeTesting')?.safe
    ).toBe(true);
    expect(
      report.capabilities.find((item) => item.id === 'fixtureTiktokIntake')?.safe
    ).toBe(true);
    expect(
      report.capabilities.find((item) => item.id === 'realTiktokIntake')?.safe
    ).toBe(false);
  });

  it('reports live TikTok intake as safe only when connected and healthy', async () => {
    const { db, dir } = createDbFixture(tempDirs, dbs);
    const report = await runPreflightChecks({
      db,
      dbPath: join(dir, 'engine.sqlite'),
      backupDir: join(dir, 'backups'),
      logsDir: join(dir, 'logs'),
      liveMode: true,
      agent: healthyAgent(),
      connectorHealth: () => [
        tiktokHealth({
          status: 'healthy',
          details: {
            enabled: true,
            mode: 'live',
            username: 'streamer',
            connected: true,
            liveReady: true,
            liveModeSupported: true,
            fixtureReplayAvailable: true,
            manualInjectionAvailable: true,
            rawEventLogging: false,
            duplicateSuppressedCount: 0,
          },
        }),
      ],
      expectedMigrationIds: getCoreMigrations().map((migration) => migration.id),
      callbackProbe: async () => true,
    });

    expect(
      report.capabilities.find((item) => item.id === 'realTiktokIntake')?.safe
    ).toBe(true);
  });

  it('reports live TikTok intake as unsafe when live mode is configured but disconnected', async () => {
    const { db, dir } = createDbFixture(tempDirs, dbs);
    const report = await runPreflightChecks({
      db,
      dbPath: join(dir, 'engine.sqlite'),
      backupDir: join(dir, 'backups'),
      logsDir: join(dir, 'logs'),
      liveMode: true,
      agent: healthyAgent(),
      connectorHealth: () => [
        tiktokHealth({
          status: 'degraded',
          details: {
            enabled: true,
            mode: 'live',
            username: 'streamer',
            connected: false,
            liveReady: false,
            liveModeSupported: true,
            fixtureReplayAvailable: true,
            manualInjectionAvailable: true,
            rawEventLogging: false,
            duplicateSuppressedCount: 0,
          },
        }),
      ],
      expectedMigrationIds: getCoreMigrations().map((migration) => migration.id),
      callbackProbe: async () => true,
    });

    expect(
      report.capabilities.find((item) => item.id === 'realTiktokIntake')?.safe
    ).toBe(false);
  });
});

describe('buildCursePreflightAdditions', () => {
  it('reports manual and fixture curse testing as safe when intake and configured outputs are ready', () => {
    const diagnostics: CurseModuleDiagnostics = {
      enabled: true,
      configValid: true,
      configErrors: [],
      configuredOutputs: {
        overlay: true,
        obs: false,
        serial: false,
        audio: false,
      },
      clarityScore: 0,
      activeCurseCount: 0,
      cooldowns: {
        globalMs: 10000,
        viewerMs: 30000,
        typeMs: 15000,
      },
      liveTikTokGate: {
        configAllowsInput: false,
        armed: false,
        canProcessLiveInput: false,
        blockedReason: 'live_tiktok_config_disabled',
        updatedAt: new Date().toISOString(),
        armedAt: null,
        disarmedAt: null,
        lastChangedBy: null,
      },
    };

    const additions = buildCursePreflightAdditions(diagnostics, [
      {
        id: 'manualIntakeTesting',
        status: 'pass',
        safe: true,
        message: 'manual ready',
      },
      {
        id: 'fixtureTiktokIntake',
        status: 'pass',
        safe: true,
        message: 'fixture ready',
      },
      {
        id: 'realTiktokIntake',
        status: 'fail',
        safe: false,
        message: 'live not ready',
        blockers: ['TikTok live transport adapter is not installed in this build'],
      },
      {
        id: 'realOverlayUse',
        status: 'pass',
        safe: true,
        message: 'overlay ready',
      },
    ]);

    expect(additions.checks[0]?.status).toBe('pass');
    expect(additions.capabilities.find((item) => item.id === 'curseManualTesting')?.safe).toBe(
      true
    );
    expect(additions.capabilities.find((item) => item.id === 'curseFixtureTesting')?.safe).toBe(
      true
    );
    expect(additions.capabilities.find((item) => item.id === 'curseLiveTikTokUse')?.safe).toBe(
      false
    );
  });

  it('reports curse manual testing as unsafe when enabled outputs are unavailable', () => {
    const diagnostics: CurseModuleDiagnostics = {
      enabled: true,
      configValid: true,
      configErrors: [],
      configuredOutputs: {
        overlay: true,
        obs: true,
        serial: true,
        audio: true,
      },
      clarityScore: 3,
      activeCurseCount: 1,
      cooldowns: {
        globalMs: 10000,
        viewerMs: 30000,
        typeMs: 15000,
      },
      liveTikTokGate: {
        configAllowsInput: true,
        armed: false,
        canProcessLiveInput: false,
        blockedReason: 'live_tiktok_disarmed',
        updatedAt: new Date().toISOString(),
        armedAt: null,
        disarmedAt: null,
        lastChangedBy: null,
      },
    };

    const additions = buildCursePreflightAdditions(diagnostics, [
      {
        id: 'manualIntakeTesting',
        status: 'pass',
        safe: true,
        message: 'manual ready',
      },
      {
        id: 'fixtureTiktokIntake',
        status: 'pass',
        safe: true,
        message: 'fixture ready',
      },
      {
        id: 'realTiktokIntake',
        status: 'fail',
        safe: false,
        message: 'live not ready',
        blockers: ['TikTok live transport adapter is not installed in this build'],
      },
      {
        id: 'realOverlayUse',
        status: 'fail',
        safe: false,
        message: 'overlay not ready',
        blockers: ['overlay TCP connector is not ready'],
      },
      {
        id: 'realObsUse',
        status: 'fail',
        safe: false,
        message: 'obs not ready',
        blockers: ['OBS connector is not ready'],
      },
      {
        id: 'realSerialUse',
        status: 'fail',
        safe: false,
        message: 'serial not ready',
        blockers: ['serial connector is not ready'],
      },
      {
        id: 'walkonAudioTesting',
        status: 'fail',
        safe: false,
        message: 'audio not ready',
        blockers: ['agent audio is not ready'],
      },
    ]);

    const manual = additions.capabilities.find((item) => item.id === 'curseManualTesting');
    expect(manual?.safe).toBe(false);
    expect(manual?.blockers).toContain('overlay output is enabled but not ready');
    expect(manual?.blockers).toContain('OBS output is enabled but not ready');
    expect(manual?.blockers).toContain('serial output is enabled but not ready');
    expect(manual?.blockers).toContain('audio output is enabled but agent audio is not ready');
  });
});

function createDbFixture(
  tempDirs: string[],
  dbs: BetterSqliteClient[]
): { db: BetterSqliteClient; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'sie-preflight-obs-'));
  tempDirs.push(dir);
  const db = new BetterSqliteClient(join(dir, 'engine.sqlite'));
  dbs.push(db);
  applyMigrations(db, getCoreMigrations(), getLogger());
  return { db, dir };
}

function healthyAgent(): AgentClient {
  return {
    async ping() {
      return true;
    },
    async pingInfo() {
      return {
        version: '0.1.0',
        protocolVersion: 2,
        supportedPlaybackAckStates: ['started', 'queued', 'rejected'],
        callbackEventSchemaVersion: 1,
      };
    },
    async play() {
      return { ok: false, code: 'unsupported', message: 'not used' } as any;
    },
    async stop() {},
    async test() {
      return { ok: false, code: 'unsupported', message: 'not used' } as any;
    },
    async status() {
      return {
        playing: false,
        currentFile: null,
        queueLength: 0,
        cooldownRemainingSeconds: 0,
        version: '0.1.0',
        protocolVersion: 2,
        callbackEventSchemaVersion: 1,
        supportedPlaybackAckStates: ['started', 'queued', 'rejected'],
      };
    },
  };
}

function obsHealth(input: {
  status: ConnectorHealth['status'];
  details: Record<string, unknown>;
}): ConnectorHealth {
  return {
    connectorId: 'obs',
    status: input.status,
    since: new Date().toISOString(),
    message: 'obs test health',
    details: input.details,
  };
}

function overlayHealth(input: {
  status: ConnectorHealth['status'];
  details: Record<string, unknown>;
}): ConnectorHealth {
  return {
    connectorId: 'overlay-tcp',
    status: input.status,
    since: new Date().toISOString(),
    message: 'overlay test health',
    details: input.details,
  };
}

function serialHealth(input: {
  status: ConnectorHealth['status'];
  details: Record<string, unknown>;
}): ConnectorHealth {
  return {
    connectorId: 'serial',
    status: input.status,
    since: new Date().toISOString(),
    message: 'serial test health',
    details: input.details,
  };
}

function tiktokHealth(input: {
  status: ConnectorHealth['status'];
  details: Record<string, unknown>;
}): ConnectorHealth {
  return {
    connectorId: 'tiktok',
    status: input.status,
    since: new Date().toISOString(),
    message: 'tiktok test health',
    details: input.details,
  };
}
