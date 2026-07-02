import 'dotenv/config';

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

function parseJsonArrayEnv<T>(
  primaryName: string,
  fallbackName: string | null,
  fallbackValue: T[]
): T[] {
  const raw =
    process.env[primaryName] ??
    (fallbackName ? process.env[fallbackName] : undefined);
  if (!raw || raw.trim().length === 0) return fallbackValue;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error('expected a JSON array');
    }
    return parsed as T[];
  } catch (err) {
    throw new Error(
      `Invalid JSON for ${primaryName}${fallbackName ? `/${fallbackName}` : ''}: ${(err as Error).message}`
    );
  }
}

function optionalEnv(primaryName: string, fallbackName?: string): string {
  return process.env[primaryName] ?? (fallbackName ? process.env[fallbackName] : '') ?? '';
}

function parseTikTokMode(raw: string | undefined): 'disabled' | 'manual' | 'fixture' | 'live' {
  switch ((raw ?? '').trim().toLowerCase()) {
    case '':
    case 'disabled':
      return 'disabled';
    case 'manual':
      return 'manual';
    case 'fixture':
      return 'fixture';
    case 'live':
      return 'live';
    default:
      throw new Error(
        `Invalid TIKTOK_MODE value: ${raw}. Expected disabled, manual, fixture, or live.`
      );
  }
}

const configuredTikTokMode = parseTikTokMode(
  process.env.TIKTOK_MODE ??
    (process.env.TIKTOK_ENABLED === '1' ? 'manual' : 'disabled')
);

export const engineConfig = {
  host: process.env.ENGINE_HOST ?? '127.0.0.1',
  port: Number(process.env.ENGINE_PORT ?? 4310),
  dbPath: process.env.DB_PATH ?? './data/engine.sqlite',
  liveMode: process.env.ENGINE_LIVE_MODE === '1',

  twitch: {
    channel: process.env.TWITCH_CHANNEL ?? '',
    botUsername: process.env.TWITCH_BOT_USERNAME ?? '',
    botOauth: process.env.TWITCH_BOT_OAUTH ?? '',
    commandRateLimit: {
      windowSeconds: Math.max(1, Number(process.env.CHAT_CMD_RATE_LIMIT_WINDOW_SECONDS ?? 30)),
      maxCommandsPerWindow: Math.max(1, Number(process.env.CHAT_CMD_RATE_LIMIT_MAX_PER_WINDOW ?? 6)),
    },
    enabled:
      !!process.env.TWITCH_CHANNEL &&
      !!process.env.TWITCH_BOT_USERNAME &&
      !!process.env.TWITCH_BOT_OAUTH,
  },

  discord: {
    webhookUrl: process.env.DISCORD_WEBHOOK_URL ?? '',
    enabled: !!process.env.DISCORD_WEBHOOK_URL,
  },

  agent: {
    baseUrl: req('AGENT_BASE_URL'),
    sharedSecret: req('AGENT_SHARED_SECRET'),
    eventSecret: process.env.AGENT_EVENT_SECRET ?? req('AGENT_SHARED_SECRET'),
  },

  connectors: {
    obs: {
      enabled: process.env.OBS_ENABLED === '1',
      dryRun: process.env.OBS_DRY_RUN !== '0',
      url: optionalEnv('OBS_WS_URL', 'OBS_WEBSOCKET_URL') || 'ws://127.0.0.1:4455',
      password: optionalEnv('OBS_WS_PASSWORD', 'OBS_WEBSOCKET_PASSWORD'),
      reconnectBaseDelayMs: Math.max(
        250,
        Number(process.env.OBS_RECONNECT_BASE_DELAY_MS ?? 1000)
      ),
      reconnectMaxDelayMs: Math.max(
        1000,
        Number(process.env.OBS_RECONNECT_MAX_DELAY_MS ?? 15000)
      ),
      connectTimeoutMs: Math.max(
        1000,
        Number(process.env.OBS_CONNECT_TIMEOUT_MS ?? 5000)
      ),
      requestTimeoutMs: Math.max(
        1000,
        Number(process.env.OBS_REQUEST_TIMEOUT_MS ?? 3000)
      ),
      resetSceneItems: parseJsonArrayEnv<{
        sceneName: string;
        sourceName: string;
        visible: boolean;
      }>('OBS_RESET_SCENE_ITEMS', null, []),
      resetFilters: parseJsonArrayEnv<{
        sourceName: string;
        filterName: string;
        enabled: boolean;
      }>('OBS_RESET_FILTERS', null, []),
    },
    overlay: {
      enabled: process.env.OVERLAY_TCP_ENABLED === '1',
      dryRun: process.env.OVERLAY_TCP_DRY_RUN !== '0',
      host: process.env.OVERLAY_TCP_HOST ?? '127.0.0.1',
      port: Number(process.env.OVERLAY_TCP_PORT ?? 4510),
      heartbeatIntervalMs: Math.max(
        1000,
        Number(process.env.OVERLAY_TCP_HEARTBEAT_INTERVAL_MS ?? 5000)
      ),
      clientTimeoutMs: Math.max(
        2000,
        Number(process.env.OVERLAY_TCP_CLIENT_TIMEOUT_MS ?? 15000)
      ),
    },
    serial: {
      enabled: process.env.SERIAL_ENABLED === '1',
      dryRun: process.env.SERIAL_DRY_RUN !== '0',
      port: process.env.SERIAL_PORT ?? 'COM3',
      baudRate: Number(process.env.SERIAL_BAUD_RATE ?? 115200),
      protocolVersion: Math.max(
        1,
        Number(process.env.SERIAL_PROTOCOL_VERSION ?? 1)
      ),
      commandTimeoutMs: Math.max(
        250,
        Number(process.env.SERIAL_COMMAND_TIMEOUT_MS ?? process.env.SERIAL_ACK_TIMEOUT_MS ?? 1500)
      ),
      reconnectBaseDelayMs: Math.max(
        250,
        Number(process.env.SERIAL_RECONNECT_BASE_DELAY_MS ?? 1000)
      ),
      reconnectMaxDelayMs: Math.max(
        1000,
        Number(process.env.SERIAL_RECONNECT_MAX_DELAY_MS ?? 10000)
      ),
      queueMaxDepth: Math.max(
        1,
        Number(process.env.SERIAL_QUEUE_MAX_DEPTH ?? 10)
      ),
      safeStartupReset: process.env.SERIAL_SAFE_STARTUP_RESET === '1',
      audienceCertified: process.env.SERIAL_AUDIENCE_CERTIFIED === '1',
    },
    tiktok: {
      enabled:
        process.env.TIKTOK_ENABLED === '1' || configuredTikTokMode !== 'disabled',
      mode: configuredTikTokMode,
      username: process.env.TIKTOK_USERNAME ?? '',
      liveConnectTimeoutMs: Math.max(
        1000,
        Number(process.env.TIKTOK_LIVE_CONNECT_TIMEOUT_MS ?? 15000)
      ),
      reconnectBaseDelayMs: Math.max(
        250,
        Number(process.env.TIKTOK_RECONNECT_BASE_DELAY_MS ?? 1000)
      ),
      reconnectMaxDelayMs: Math.max(
        1000,
        Number(process.env.TIKTOK_RECONNECT_MAX_DELAY_MS ?? 30000)
      ),
      eventIdTtlMs: Math.max(
        1000,
        Number(process.env.TIKTOK_EVENT_ID_TTL_MS ?? 600000)
      ),
      rawEventLogging: process.env.TIKTOK_RAW_EVENT_LOGGING === '1',
    },
  },
} as const;
