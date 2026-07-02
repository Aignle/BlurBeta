/**
 * Engine bootstrap. The order is deliberate:
 *   1. Load env + config.
 *   2. Open DB and apply core + module migrations.
 *   3. Build runtime services (event sink, persistence, connectors, effects).
 *   4. Run startup recovery.
 *   5. Build module context and register modules.
 *   6. Wire Twitch chat and session commands.
 *   7. Start HTTP server.
 */

import {
  CommandRegistry,
  EffectRouter,
  EventBus,
  emitEngineEvent,
  getLogger,
  type ModuleContext,
} from '@sie/core';
import {
  BetterSqliteClient,
  SqliteRuntimeStateStore,
  SqliteSettingsStore,
  applyMigrations,
  getCoreMigrations,
} from '@sie/db';
import {
  ENGINE_EVENT_SECRET_HEADER,
  isIntakeViewerEventType,
  type IntakeViewerEvent,
} from '@sie/shared';
import { getCurseService } from '@sie/module-curse';
import { engineConfig } from './config.js';
import { AgentHttpClient } from './agent/client.js';
import { buildServer } from './server.js';
import { ObsOutputConnector } from './connectors/obs/index.js';
import { OverlayTcpOutputConnector } from './connectors/overlay-tcp/index.js';
import { SerialOutputConnector } from './connectors/serial/index.js';
import { TikTokInputConnector } from './connectors/tiktok/index.js';
import { createTikTokLiveAdapter } from './connectors/tiktok/live-adapter.js';
import { AgentAudioOutputConnector } from './connectors/agent-audio/index.js';
import { EngineConnectorRegistry } from './connectors/registry.js';
import { DiscordWebhookClient } from './discord/webhook.js';
import { enabledModules } from './modules/loader.js';
import {
  buildCursePreflightAdditions,
  createPreflightProbeEvent,
  runPreflightChecks,
} from './preflight.js';
import { runPanicReset, runStartupRecovery } from './runtime/recovery.js';
import { SessionManager } from './session.js';
import { createTwitchAdapter } from './twitch/chat.js';

async function main() {
  const logger = getLogger().child({ app: 'engine' });
  logger.info('starting engine');

  const db = new BetterSqliteClient(engineConfig.dbPath);
  const coreMigrations = getCoreMigrations();
  applyMigrations(db, coreMigrations, logger);
  for (const m of enabledModules) {
    if (m.migrations) applyMigrations(db, m.migrations, logger.child({ module: m.id }));
  }
  const expectedMigrationIds = [
    ...coreMigrations.map((migration) => migration.id),
    ...enabledModules.flatMap((module) =>
      (module.migrations ?? []).map((migration) => migration.id)
    ),
  ];

  const runtime = new SqliteRuntimeStateStore(db);
  const events = new EventBus();
  const emitEvent = async (event: Parameters<typeof emitEngineEvent>[1]) => {
    emitEngineEvent(db, event);
    if (isIntakeViewerEventType(event.type)) {
      await events.emit(event.type, event as IntakeViewerEvent);
    }
  };
  const connectors = new EngineConnectorRegistry({
    logger: logger.child({ component: 'connectors' }),
    runtime,
    emitEvent,
  });

  const agentClient = new AgentHttpClient(
    engineConfig.agent,
    logger.child({ component: 'agent' }),
    db
  );
  connectors.register(
    new AgentAudioOutputConnector(
      agentClient,
      { liveMode: engineConfig.liveMode },
      connectors.handleHealthChange
    ),
    'agent'
  );
  connectors.register(
    new ObsOutputConnector(
      engineConfig.connectors.obs,
      connectors.handleHealthChange,
      { logger: logger.child({ component: 'obs' }) }
    ),
    'obs'
  );
  connectors.register(
    new OverlayTcpOutputConnector(
      engineConfig.connectors.overlay,
      connectors.handleHealthChange,
      { logger: logger.child({ component: 'overlay-tcp' }) }
    ),
    'overlay'
  );
  connectors.register(
    new SerialOutputConnector(
      engineConfig.connectors.serial,
      connectors.handleHealthChange,
      { logger: logger.child({ component: 'serial' }) }
    ),
    'arduino'
  );
  const tiktokConnector = new TikTokInputConnector(
    engineConfig.connectors.tiktok,
    connectors.handleHealthChange,
    {
      logger: logger.child({ component: 'tiktok' }),
      runtime,
      emitEvent,
      createLiveAdapter: (config) =>
        createTikTokLiveAdapter(config, {
          logger: logger.child({ component: 'tiktok-live' }),
        }),
    }
  );
  connectors.register(tiktokConnector);
  await connectors.startAll();

  const effectRouter = new EffectRouter({
    connectors: connectors.getOutputConnectors(),
    emitEvent,
    runtime,
    logger: logger.child({ component: 'effects' }),
  });
  await runStartupRecovery({
    runtime,
    effects: effectRouter,
    emitEvent,
    logger: logger.child({ component: 'recovery' }),
    includeSerialStartupReset:
      engineConfig.connectors.serial.enabled &&
      !engineConfig.connectors.serial.dryRun &&
      engineConfig.connectors.serial.safeStartupReset,
  });

  const commands = new CommandRegistry(logger);
  const discord = new DiscordWebhookClient(
    engineConfig.discord,
    logger.child({ component: 'discord' })
  );
  const settings = new SqliteSettingsStore(db);
  const session = new SessionManager(db, events, logger.child({ component: 'session' }));

  const ctx: ModuleContext = {
    logger,
    db,
    discord,
    settings,
    commands,
    events,
    effects: effectRouter,
    runtime,
    currentSessionId: () => session.current(),
  };

  for (const m of enabledModules) {
    logger.info({ id: m.id }, 'loading module');
    await m.init?.(ctx);
    m.registerCommands?.(ctx);
    m.registerEvents?.(ctx);
  }

  const twitch = createTwitchAdapter({
    cfg: engineConfig.twitch,
    commands,
    events,
    logger: logger.child({ component: 'twitch' }),
    onMessage: async (msg) => {
      const upsertUser = db.prepare<
        [string | null, string, string | null, number, number],
        { id: number }
      >(
        `INSERT INTO users (twitch_user_id, twitch_login, display_name, is_subscriber, last_seen_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (twitch_login) DO UPDATE SET
           last_seen_at = excluded.last_seen_at,
           display_name = COALESCE(excluded.display_name, users.display_name),
           is_subscriber = MAX(users.is_subscriber, excluded.is_subscriber)
         RETURNING id`
      );
      const row = upsertUser.get(
        msg.user.id ?? null,
        msg.user.login,
        msg.user.displayName ?? null,
        msg.user.isSubscriber || msg.user.isMod || msg.user.isBroadcaster ? 1 : 0,
        msg.receivedAt
      );
      if (!row) return;
      session.noteMessage(row.id, msg.user.login);
    },
  });
  await twitch.start();

  commands.register({
    module: 'engine',
    trigger: '!stream',
    subcommand: 'start',
    permission: 'mod',
    description: 'Start a stream session.',
    handler: async ({ reply }) => {
      const r = session.start();
      await reply(`Session #${r.id} started.`);
    },
  });
  commands.register({
    module: 'engine',
    trigger: '!stream',
    subcommand: 'end',
    permission: 'mod',
    description: 'End the active stream session.',
    handler: async ({ reply }) => {
      const r = session.end();
      await reply(r ? `Session #${r.id} ended.` : 'No session was active.');
    },
  });

  const app = await buildServer({
    ctx,
    session,
    logger: logger.child({ component: 'http' }),
    agentEventSecret: engineConfig.agent.eventSecret,
    agentStatus: () => agentClient.status(),
    connectorHealth: () => connectors.getHealth(),
    runtimeStore: runtime,
    tiktok: tiktokConnector,
    curseState: () => getCurseService()?.getState() ?? null,
    panicReset: () =>
      runPanicReset({
        runtime,
        effects: effectRouter,
        emitEvent,
        logger: logger.child({ component: 'panic-reset' }),
        clearActiveCurses: async (meta) =>
          (await getCurseService()?.clearActiveCurses(meta, {
            emitCleanupEffects: false,
            reason: 'panic_reset',
          })) ?? { cleared: 0 },
      }),
    preflight: () =>
      (async () => {
        const base = await runPreflightChecks({
          db,
          dbPath: engineConfig.dbPath,
          backupDir: './data/backups',
          logsDir: './data',
          liveMode: engineConfig.liveMode,
          agent: agentClient,
          connectorHealth: () => connectors.getHealth(),
          expectedMigrationIds,
          envChecks: [
            {
              name: 'AGENT_BASE_URL',
              present: !!process.env.AGENT_BASE_URL,
              placeholder: isPlaceholderValue(process.env.AGENT_BASE_URL),
              requiredFor: 'walk-on audio testing',
              valuePreview: previewValue(process.env.AGENT_BASE_URL),
            },
            {
              name: 'AGENT_SHARED_SECRET',
              present: !!process.env.AGENT_SHARED_SECRET,
              placeholder: isPlaceholderValue(process.env.AGENT_SHARED_SECRET),
              requiredFor: 'agent playback control',
              valuePreview: previewValue(process.env.AGENT_SHARED_SECRET),
            },
            {
              name: 'AGENT_EVENT_SECRET',
              present: !!(process.env.AGENT_EVENT_SECRET ?? process.env.AGENT_SHARED_SECRET),
              placeholder: isPlaceholderValue(
                process.env.AGENT_EVENT_SECRET ?? process.env.AGENT_SHARED_SECRET
              ),
              requiredFor: 'playback completion telemetry',
              valuePreview: previewValue(
                process.env.AGENT_EVENT_SECRET ?? process.env.AGENT_SHARED_SECRET
              ),
            },
            ...(engineConfig.connectors.obs.enabled
              ? [
                  {
                    name: 'OBS_WS_URL',
                    present: !!engineConfig.connectors.obs.url,
                    placeholder: false,
                    requiredFor: engineConfig.connectors.obs.dryRun
                      ? 'OBS dry-run testing'
                      : 'real OBS transport',
                    valuePreview: previewValue(engineConfig.connectors.obs.url),
                  },
                ]
              : []),
            ...(engineConfig.connectors.overlay.enabled
              ? [
                  {
                    name: 'OVERLAY_TCP_HOST',
                    present: !!engineConfig.connectors.overlay.host,
                    placeholder: false,
                    requiredFor: 'real overlay TCP transport',
                    valuePreview: previewValue(engineConfig.connectors.overlay.host),
                  },
                  {
                    name: 'OVERLAY_TCP_PORT',
                    present: Number.isFinite(engineConfig.connectors.overlay.port),
                    placeholder: false,
                    requiredFor: 'real overlay TCP transport',
                    valuePreview: String(engineConfig.connectors.overlay.port),
                  },
                  {
                    name: 'OVERLAY_TCP_HEARTBEAT_INTERVAL_MS',
                    present: Number.isFinite(engineConfig.connectors.overlay.heartbeatIntervalMs),
                    placeholder: false,
                    requiredFor: 'real overlay TCP transport',
                    valuePreview: String(engineConfig.connectors.overlay.heartbeatIntervalMs),
                  },
                  {
                    name: 'OVERLAY_TCP_CLIENT_TIMEOUT_MS',
                    present: Number.isFinite(engineConfig.connectors.overlay.clientTimeoutMs),
                    placeholder: false,
                    requiredFor: 'real overlay TCP transport',
                    valuePreview: String(engineConfig.connectors.overlay.clientTimeoutMs),
                  },
                ]
              : []),
            ...(engineConfig.connectors.serial.enabled
              ? [
                  {
                    name: 'SERIAL_PORT',
                    present: !!engineConfig.connectors.serial.port,
                    placeholder: false,
                    requiredFor: 'real serial transport',
                    valuePreview: previewValue(engineConfig.connectors.serial.port),
                  },
                  {
                    name: 'SERIAL_BAUD_RATE',
                    present: Number.isFinite(engineConfig.connectors.serial.baudRate),
                    placeholder: false,
                    requiredFor: 'real serial transport',
                    valuePreview: String(engineConfig.connectors.serial.baudRate),
                  },
                  {
                    name: 'SERIAL_PROTOCOL_VERSION',
                    present: Number.isFinite(engineConfig.connectors.serial.protocolVersion),
                    placeholder: false,
                    requiredFor: 'real serial transport',
                    valuePreview: String(engineConfig.connectors.serial.protocolVersion),
                  },
                  {
                    name: 'SERIAL_COMMAND_TIMEOUT_MS',
                    present: Number.isFinite(engineConfig.connectors.serial.commandTimeoutMs),
                    placeholder: false,
                    requiredFor: 'real serial transport',
                    valuePreview: String(engineConfig.connectors.serial.commandTimeoutMs),
                  },
                  {
                    name: 'SERIAL_QUEUE_MAX_DEPTH',
                    present: Number.isFinite(engineConfig.connectors.serial.queueMaxDepth),
                    placeholder: false,
                    requiredFor: 'real serial transport',
                    valuePreview: String(engineConfig.connectors.serial.queueMaxDepth),
                  },
                ]
              : []),
            ...(engineConfig.connectors.tiktok.enabled
              ? [
                  {
                    name: 'TIKTOK_MODE',
                    present: !!engineConfig.connectors.tiktok.mode,
                    placeholder: false,
                    requiredFor:
                      engineConfig.connectors.tiktok.mode === 'live'
                        ? 'real TikTok LIVE intake'
                        : engineConfig.connectors.tiktok.mode === 'fixture'
                          ? 'fixture TikTok intake'
                          : 'manual TikTok intake',
                    valuePreview: engineConfig.connectors.tiktok.mode,
                  },
                  {
                    name: 'TIKTOK_EVENT_ID_TTL_MS',
                    present: Number.isFinite(engineConfig.connectors.tiktok.eventIdTtlMs),
                    placeholder: false,
                    requiredFor: 'TikTok intake idempotency',
                    valuePreview: String(engineConfig.connectors.tiktok.eventIdTtlMs),
                  },
                  ...(engineConfig.connectors.tiktok.mode === 'live'
                    ? [
                        {
                          name: 'TIKTOK_USERNAME',
                          present: !!engineConfig.connectors.tiktok.username,
                          placeholder: isPlaceholderValue(
                            engineConfig.connectors.tiktok.username
                          ),
                          requiredFor: 'real TikTok LIVE intake',
                          valuePreview: previewValue(
                            engineConfig.connectors.tiktok.username
                          ),
                        },
                        {
                          name: 'TIKTOK_LIVE_CONNECT_TIMEOUT_MS',
                          present: Number.isFinite(
                            engineConfig.connectors.tiktok.liveConnectTimeoutMs
                          ),
                          placeholder: false,
                          requiredFor: 'real TikTok LIVE intake',
                          valuePreview: String(
                            engineConfig.connectors.tiktok.liveConnectTimeoutMs
                          ),
                        },
                      ]
                    : []),
                ]
              : []),
          ],
          callbackProbe: async () => {
            const res = await fetch(
              `http://${engineConfig.host}:${engineConfig.port}/api/agent/events`,
              {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  [ENGINE_EVENT_SECRET_HEADER]: engineConfig.agent.eventSecret,
                },
                body: JSON.stringify(createPreflightProbeEvent()),
              }
            );
            return res.ok;
          },
        });
        const curseAdditions = buildCursePreflightAdditions(
          getCurseService()?.getDiagnostics() ?? null,
          base.capabilities
        );
        const checks = [...base.checks, ...curseAdditions.checks];
        const capabilities = [...base.capabilities, ...curseAdditions.capabilities];
        const summary = checks.reduce(
          (acc, check) => {
            acc[check.status] += 1;
            return acc;
          },
          { pass: 0, warn: 0, fail: 0 }
        );
        return {
          ...base,
          checks,
          capabilities,
          summary,
        };
      })(),
  });
  for (const m of enabledModules) m.registerRoutes?.(ctx, app);

  await app.listen({ host: engineConfig.host, port: engineConfig.port });
  logger.info(`dashboard at http://${engineConfig.host}:${engineConfig.port}`);

  const shutdown = async (sig: string) => {
    logger.info({ sig }, 'shutting down');
    await twitch.stop();
    await app.close();
    await connectors.stopAll();
    db.close();
    for (const m of enabledModules) await m.shutdown?.();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('engine failed to start:', err);
  process.exit(1);
});

function isPlaceholderValue(value: string | undefined): boolean {
  if (!value) return false;
  return /change-me|yourchannel|yourbot|oauth:xxxxxxxx/i.test(value);
}

function previewValue(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (value.length <= 16) return value;
  return `${value.slice(0, 6)}...${value.slice(-4)}`;
}
