import { randomUUID } from 'node:crypto';
import net, { type AddressInfo, type Server, type Socket } from 'node:net';
import type { Logger } from '@sie/core';
import type { EffectDispatchCommand, EffectExecutionResult } from '@sie/shared';
import type { OutputConnector } from '@sie/core';
import {
  OVERLAY_PROTOCOL_VERSION,
  createEmptyOverlaySnapshot,
  createOverlayMessage,
  encodeOverlayMessage,
  parseOverlayClientMessage,
  type OverlayClientMessage,
  type OverlayCurseState,
  type OverlaySnapshotState,
  type OverlayWireMessage,
} from '@sie/shared';
import { ManagedConnector } from '../base.js';

const SUPPORTED_OVERLAY_EFFECT_KINDS = [
  'overlay.curse.show',
  'overlay.clear',
] as const;

export interface OverlayTcpConnectorConfig {
  enabled: boolean;
  dryRun: boolean;
  host: string;
  port: number;
  heartbeatIntervalMs: number;
  clientTimeoutMs: number;
}

interface OverlayTcpConnectorDependencies {
  logger?: Logger;
  createServer?: (listener: (socket: Socket) => void) => Server;
  clientIdFactory?: () => string;
}

interface OverlayClientRecord {
  id: string;
  socket: Socket;
  buffer: string;
  connectedAt: string;
  lastActivityAt: string;
  lastPingId?: string;
  clientName?: string;
  clientVersion?: string;
  ready: boolean;
}

export class OverlayTcpOutputConnector
  extends ManagedConnector
  implements OutputConnector<EffectDispatchCommand, EffectExecutionResult>
{
  readonly kind = 'output' as const;
  private readonly logger: Logger;
  private readonly createServerImpl: (listener: (socket: Socket) => void) => Server;
  private readonly clientIdFactory: () => string;
  private server: Server | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly clients = new Map<string, OverlayClientRecord>();
  private stopping = false;
  private snapshot: OverlaySnapshotState = createEmptyOverlaySnapshot();
  private lastErrorMessage: string | null = null;
  private lastSuccessfulListenAt: string | null = null;

  constructor(
    private readonly cfg: OverlayTcpConnectorConfig,
    onHealthChange?: (health: ReturnType<ManagedConnector['getHealth']>) => void,
    deps?: OverlayTcpConnectorDependencies
  ) {
    super('overlay-tcp', 'output', onHealthChange);
    this.logger = deps?.logger ?? consoleBackedLogger();
    this.createServerImpl = deps?.createServer ?? ((listener) => net.createServer(listener));
    this.clientIdFactory = deps?.clientIdFactory ?? randomUUID;
  }

  async start(): Promise<void> {
    this.stopping = false;
    this.snapshot = createEmptyOverlaySnapshot();
    this.lastErrorMessage = null;

    if (!this.cfg.enabled) {
      this.setHealth('stopped', 'overlay TCP connector disabled', this.healthDetails({
        liveReady: false,
        stubbed: false,
      }));
      return;
    }

    if (this.cfg.dryRun) {
      this.setHealth('healthy', 'overlay TCP dry-run connector ready', this.healthDetails({
        liveReady: false,
        stubbed: false,
        listenerRunning: false,
      }));
      return;
    }

    this.setHealth('starting', 'starting overlay TCP listener', this.healthDetails({
      liveReady: false,
      stubbed: false,
    }));

    try {
      await this.startServer();
      this.startHeartbeat();
      this.refreshHealth();
    } catch (err) {
      const message = normalizeOverlayError(err);
      this.lastErrorMessage = message;
      this.setHealth('failed', 'overlay TCP listener failed to start', this.healthDetails({
        liveReady: false,
        stubbed: false,
        listenerRunning: false,
      }));
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearHeartbeat();

    for (const client of [...this.clients.values()]) {
      client.socket.destroy();
      this.clients.delete(client.id);
    }

    await this.closeServer();
    this.setHealth('stopped', 'overlay TCP connector stopped', this.healthDetails({
      liveReady: false,
      stubbed: false,
      listenerRunning: false,
    }));
  }

  async execute(command: EffectDispatchCommand): Promise<EffectExecutionResult> {
    const startedAt = new Date().toISOString();
    if (
      !SUPPORTED_OVERLAY_EFFECT_KINDS.includes(
        command.intent.kind as (typeof SUPPORTED_OVERLAY_EFFECT_KINDS)[number]
      )
    ) {
      return failedResult(
        command.effectId,
        this.id,
        startedAt,
        `unsupported overlay effect: ${command.intent.kind}`
      );
    }

    if (this.cfg.dryRun || command.dryRun) {
      return {
        effectId: command.effectId,
        status: 'dry_run',
        connectorId: this.id,
        startedAt,
        completedAt: new Date().toISOString(),
        durationMs: 0,
        message: 'overlay TCP dry-run execution skipped live transport',
        details: {
          clientCount: this.clients.size,
          intent: command.intent.kind,
          liveReady: false,
          protocolVersion: OVERLAY_PROTOCOL_VERSION,
          supportedEffectKinds: [...SUPPORTED_OVERLAY_EFFECT_KINDS],
        },
      };
    }

    if (!this.server || !this.server.listening) {
      return failedResult(
        command.effectId,
        this.id,
        startedAt,
        'overlay TCP listener is not running',
        {
          healthStatus: this.getHealth().status,
          lastErrorMessage: this.lastErrorMessage,
        }
      );
    }

    try {
      if (command.intent.kind === 'overlay.curse.show') {
        const updatedAt = new Date().toISOString();
        const nextCurse: OverlayCurseState = {
          curseId: command.intent.payload.curseId,
          label: command.intent.payload.label,
          durationMs: command.intent.payload.durationMs,
          updatedAt,
        };
        this.snapshot = {
          currentCurse: nextCurse,
          updatedAt,
        };

        const broadcast = await this.broadcast(
          createOverlayMessage('overlay.curse.show', nextCurse, {
            correlationId: command.correlationId,
            sentAt: updatedAt,
          })
        );

        return completedResult(
          command.effectId,
          this.id,
          startedAt,
          broadcast.failedCount > 0 && broadcast.deliveredCount === 0
            ? 'overlay TCP broadcast failed'
            : 'overlay curse broadcast applied',
          {
            clientCount: this.clients.size,
            deliveredCount: broadcast.deliveredCount,
            failedCount: broadcast.failedCount,
            snapshot: this.snapshot,
          },
          broadcast.failedCount > 0 && broadcast.deliveredCount === 0 ? 'failed' : 'completed'
        );
      }

      const clearedAt = new Date().toISOString();
      this.snapshot = createEmptyOverlaySnapshot(clearedAt);
      const broadcast = await this.broadcast(
        createOverlayMessage(
          'overlay.clear',
          { clearedAt },
          {
            correlationId: command.correlationId,
            sentAt: clearedAt,
          }
        )
      );
      return completedResult(
        command.effectId,
        this.id,
        startedAt,
        'overlay snapshot cleared',
        {
          clientCount: this.clients.size,
          deliveredCount: broadcast.deliveredCount,
          failedCount: broadcast.failedCount,
          snapshot: this.snapshot,
        },
        broadcast.failedCount > 0 && broadcast.deliveredCount === 0 ? 'failed' : 'completed'
      );
    } catch (err) {
      const message = normalizeOverlayError(err);
      this.lastErrorMessage = message;
      this.logger.error({ err, effectKind: command.intent.kind }, 'overlay effect execution failed');
      this.refreshHealth('degraded');
      return failedResult(command.effectId, this.id, startedAt, message, {
        effectKind: command.intent.kind,
      });
    }
  }

  private async startServer(): Promise<void> {
    await this.closeServer();
    const server = this.createServerImpl((socket) => {
      void this.handleClient(socket);
    });
    this.server = server;
    server.on('error', this.handleServerError);
    server.on('close', this.handleServerClose);
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(this.cfg.port, this.cfg.host);
    });
    this.lastSuccessfulListenAt = new Date().toISOString();
    this.lastErrorMessage = null;
    this.logger.info(
      {
        host: this.cfg.host,
        port: this.currentListenPort(),
      },
      'overlay TCP listener started'
    );
  }

  private async closeServer(): Promise<void> {
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    server.off('error', this.handleServerError);
    server.off('close', this.handleServerClose);
    if (!server.listening) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  private async handleClient(socket: Socket): Promise<void> {
    const clientId = this.clientIdFactory();
    const now = new Date().toISOString();
    const client: OverlayClientRecord = {
      id: clientId,
      socket,
      buffer: '',
      connectedAt: now,
      lastActivityAt: now,
      ready: false,
    };
    this.clients.set(clientId, client);
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string | Buffer) => {
      this.handleClientData(clientId, String(chunk));
    });
    socket.on('close', () => {
      this.removeClient(clientId, 'client disconnected');
    });
    socket.on('error', (err) => {
      this.logger.warn({ clientId, err }, 'overlay client socket error');
      this.lastErrorMessage = normalizeOverlayError(err);
      this.removeClient(clientId, 'client socket error');
    });

    this.logger.info({ clientId }, 'overlay client connected');
    await this.sendToClient(
      client,
      createOverlayMessage(
        'overlay.hello',
        {
          connectorId: this.id,
          heartbeatIntervalMs: this.cfg.heartbeatIntervalMs,
          clientTimeoutMs: this.cfg.clientTimeoutMs,
          supportedEffectKinds: SUPPORTED_OVERLAY_EFFECT_KINDS,
        },
        {
          correlationId: `overlay-hello:${clientId}`,
        }
      )
    );
    await this.sendSnapshot(client, `overlay-snapshot:${clientId}`);
    this.refreshHealth();
  }

  private handleClientData(clientId: string, chunk: string): void {
    const client = this.clients.get(clientId);
    if (!client) return;
    client.lastActivityAt = new Date().toISOString();
    client.buffer += chunk;

    while (true) {
      const newlineIndex = client.buffer.indexOf('\n');
      if (newlineIndex === -1) break;
      const raw = client.buffer.slice(0, newlineIndex).trim();
      client.buffer = client.buffer.slice(newlineIndex + 1);
      if (!raw) continue;
      const parsed = parseOverlayClientMessage(raw);
      if (!parsed.ok) {
        this.logger.warn(
          { clientId, error: parsed.error, receivedType: parsed.receivedType },
          'overlay client sent invalid message'
        );
        void this.sendToClient(
          client,
          createOverlayMessage(
            'overlay.error',
            {
              message: parsed.error,
              ...(parsed.receivedType ? { receivedType: parsed.receivedType } : {}),
            },
            {
              correlationId: `overlay-error:${clientId}`,
            }
          )
        );
        continue;
      }
      void this.handleClientMessage(client, parsed.message);
    }
  }

  private async handleClientMessage(
    client: OverlayClientRecord,
    message: OverlayClientMessage
  ): Promise<void> {
    client.lastActivityAt = new Date().toISOString();
    if (message.type === 'overlay.client.hello') {
      client.clientName =
        typeof message.payload.clientName === 'string'
          ? message.payload.clientName
          : client.clientName;
      client.clientVersion =
        typeof message.payload.clientVersion === 'string'
          ? message.payload.clientVersion
          : client.clientVersion;
      this.logger.info(
        {
          clientId: client.id,
          clientName: client.clientName,
          clientVersion: client.clientVersion,
        },
        'overlay client hello received'
      );
      this.refreshHealth();
      return;
    }

    if (message.type === 'overlay.pong') {
      client.lastPingId =
        typeof message.payload.pingId === 'string'
          ? message.payload.pingId
          : client.lastPingId;
      this.refreshHealth();
      return;
    }

    client.ready = message.payload.ready !== false;
    await this.sendToClient(
      client,
      createOverlayMessage(
        'overlay.test',
        {
          clientId: client.id,
          message: 'overlay client ready acknowledged',
        },
        {
          correlationId: `overlay-test:${client.id}`,
        }
      )
    );
    this.refreshHealth();
  }

  private async sendSnapshot(client: OverlayClientRecord, correlationId: string): Promise<void> {
    await this.sendToClient(
      client,
      createOverlayMessage(
        'overlay.snapshot',
        { state: this.snapshot },
        {
          correlationId,
        }
      )
    );
  }

  private async broadcast(message: OverlayWireMessage): Promise<{
    deliveredCount: number;
    failedCount: number;
  }> {
    let deliveredCount = 0;
    let failedCount = 0;
    for (const client of [...this.clients.values()]) {
      try {
        await this.sendToClient(client, message);
        deliveredCount += 1;
      } catch (err) {
        failedCount += 1;
        this.lastErrorMessage = normalizeOverlayError(err);
        this.logger.warn({ clientId: client.id, err }, 'overlay client write failed');
        client.socket.destroy();
        this.removeClient(client.id, 'client write failed');
      }
    }
    this.refreshHealth(failedCount > 0 ? 'degraded' : undefined);
    return { deliveredCount, failedCount };
  }

  private async sendToClient(
    client: OverlayClientRecord,
    message: OverlayWireMessage
  ): Promise<void> {
    if (client.socket.destroyed) {
      throw new Error(`overlay client ${client.id} is not writable`);
    }
    await new Promise<void>((resolve, reject) => {
      client.socket.write(encodeOverlayMessage(message), (err?: Error | null) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });
  }

  private startHeartbeat(): void {
    this.clearHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      void this.tickHeartbeat();
    }, this.cfg.heartbeatIntervalMs);
  }

  private clearHeartbeat(): void {
    if (!this.heartbeatTimer) return;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private async tickHeartbeat(): Promise<void> {
    const now = Date.now();
    for (const client of [...this.clients.values()]) {
      const inactiveMs = now - Date.parse(client.lastActivityAt);
      if (inactiveMs > this.cfg.clientTimeoutMs) {
        this.logger.warn({ clientId: client.id, inactiveMs }, 'overlay client timed out');
        client.socket.destroy();
        this.removeClient(client.id, 'client heartbeat timeout');
        continue;
      }
      const pingId = randomUUID();
      client.lastPingId = pingId;
      try {
        await this.sendToClient(
          client,
          createOverlayMessage(
            'overlay.ping',
            {
              pingId,
              timeoutMs: this.cfg.clientTimeoutMs,
            },
            {
              correlationId: `overlay-ping:${client.id}`,
            }
          )
        );
      } catch (err) {
        this.lastErrorMessage = normalizeOverlayError(err);
        this.logger.warn({ clientId: client.id, err }, 'overlay heartbeat send failed');
        client.socket.destroy();
        this.removeClient(client.id, 'heartbeat send failed');
      }
    }
    this.refreshHealth();
  }

  private removeClient(clientId: string, reason: string): void {
    if (!this.clients.has(clientId)) return;
    this.clients.delete(clientId);
    this.logger.info({ clientId, reason }, 'overlay client removed');
    this.refreshHealth();
  }

  private refreshHealth(preferredStatus?: 'healthy' | 'degraded'): void {
    if (!this.cfg.enabled) {
      this.setHealth('stopped', 'overlay TCP connector disabled', this.healthDetails({
        liveReady: false,
        stubbed: false,
        listenerRunning: false,
      }));
      return;
    }
    if (this.cfg.dryRun) {
      this.setHealth('healthy', 'overlay TCP dry-run connector ready', this.healthDetails({
        liveReady: false,
        stubbed: false,
        listenerRunning: false,
      }));
      return;
    }
    if (!this.server || !this.server.listening) {
      this.setHealth(
        this.lastErrorMessage ? 'failed' : 'disconnected',
        this.lastErrorMessage
          ? 'overlay TCP listener unavailable'
          : 'overlay TCP listener not running',
        this.healthDetails({
          liveReady: false,
          stubbed: false,
          listenerRunning: false,
        })
      );
      return;
    }

    const status = preferredStatus ?? 'healthy';
    const message =
      this.clients.size > 0
        ? `overlay TCP listening with ${this.clients.size} client(s)`
        : 'overlay TCP listening with zero clients';
    this.setHealth(status, message, this.healthDetails({
      liveReady: true,
      stubbed: false,
      listenerRunning: true,
    }));
  }

  private healthDetails(extra?: Record<string, unknown>): Record<string, unknown> {
    return {
      enabled: this.cfg.enabled,
      dryRun: this.cfg.dryRun,
      host: this.cfg.host,
      configuredPort: this.cfg.port,
      listeningPort: this.currentListenPort(),
      heartbeatIntervalMs: this.cfg.heartbeatIntervalMs,
      clientTimeoutMs: this.cfg.clientTimeoutMs,
      connectedClients: this.clients.size,
      lastClientActivityAt: mostRecentClientActivity(this.clients),
      lastSuccessfulListenAt: this.lastSuccessfulListenAt,
      lastErrorMessage: this.lastErrorMessage,
      protocolVersion: OVERLAY_PROTOCOL_VERSION,
      supportedEffectKinds: [...SUPPORTED_OVERLAY_EFFECT_KINDS],
      snapshotState: this.snapshot,
      ...extra,
    };
  }

  private currentListenPort(): number | null {
    if (!this.server) return null;
    const address = this.server.address();
    if (!address || typeof address === 'string') return null;
    return (address as AddressInfo).port;
  }

  private readonly handleServerError = (err: Error): void => {
    if (this.stopping) return;
    this.lastErrorMessage = normalizeOverlayError(err);
    this.logger.error({ err }, 'overlay TCP listener error');
    this.refreshHealth('degraded');
  };

  private readonly handleServerClose = (): void => {
    if (this.stopping) return;
    this.logger.warn('overlay TCP listener closed');
    this.refreshHealth('degraded');
  };
}

function mostRecentClientActivity(clients: Map<string, OverlayClientRecord>): string | null {
  let mostRecent: string | null = null;
  for (const client of clients.values()) {
    if (!mostRecent || client.lastActivityAt > mostRecent) {
      mostRecent = client.lastActivityAt;
    }
  }
  return mostRecent;
}

function completedResult(
  effectId: string,
  connectorId: string,
  startedAt: string,
  message: string,
  details?: Record<string, unknown>,
  status: EffectExecutionResult['status'] = 'completed'
): EffectExecutionResult {
  const completedAt = new Date().toISOString();
  return {
    effectId,
    status,
    connectorId,
    startedAt,
    completedAt,
    durationMs: Date.parse(completedAt) - Date.parse(startedAt),
    message,
    details,
  };
}

function failedResult(
  effectId: string,
  connectorId: string,
  startedAt: string,
  message: string,
  details?: Record<string, unknown>
): EffectExecutionResult {
  return completedResult(effectId, connectorId, startedAt, message, details, 'failed');
}

function normalizeOverlayError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'unknown overlay transport error';
}

function consoleBackedLogger(): Logger {
  return {
    info: console.log,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
    fatal: console.error,
    trace: console.debug,
    child: () => consoleBackedLogger(),
    level: 'info',
    silent: () => consoleBackedLogger(),
  } as unknown as Logger;
}
