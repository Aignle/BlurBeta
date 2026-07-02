import { randomUUID } from 'node:crypto';
import { SerialPort } from 'serialport';
import type { Logger } from '@sie/core';
import type { EffectDispatchCommand, EffectExecutionResult } from '@sie/shared';
import type { OutputConnector } from '@sie/core';
import {
  SERIAL_PROTOCOL_VERSION,
  createSerialCommandMessage,
  createSerialHelloMessage,
  createSerialPingMessage,
  createSerialResetMessage,
  encodeSerialMessage,
  parseSerialDeviceMessage,
  type SerialAckMessage,
  type SerialDeviceMessage,
  type SerialErrMessage,
  type SerialPongMessage,
  type SerialReadyMessage,
} from '@sie/shared';
import { ManagedConnector } from '../base.js';

const SUPPORTED_SERIAL_EFFECT_KINDS = [
  'serial.command',
  'serial.reset',
] as const;

export interface SerialConnectorConfig {
  enabled: boolean;
  dryRun: boolean;
  port: string;
  baudRate: number;
  protocolVersion: number;
  commandTimeoutMs: number;
  reconnectBaseDelayMs: number;
  reconnectMaxDelayMs: number;
  queueMaxDepth: number;
  safeStartupReset: boolean;
  audienceCertified: boolean;
}

export interface SerialPortLike {
  readonly isOpen: boolean;
  open(callback?: (err: Error | null) => void): void;
  close(callback?: (err: Error | null) => void): void;
  write(
    data: string | Buffer,
    callback?: (err: Error | null | undefined) => void
  ): boolean;
  drain(callback?: (err: Error | null) => void): void;
  on(event: 'open', listener: () => void): this;
  on(event: 'close', listener: (error?: Error | null) => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
  on(event: 'data', listener: (data: Buffer | string) => void): this;
  off(event: 'open', listener: () => void): this;
  off(event: 'close', listener: (error?: Error | null) => void): this;
  off(event: 'error', listener: (error: Error) => void): this;
  off(event: 'data', listener: (data: Buffer | string) => void): this;
}

interface SerialConnectorDependencies {
  logger?: Logger;
  createPort?: (options: {
    path: string;
    baudRate: number;
    autoOpen: false;
  }) => SerialPortLike;
  commandIdFactory?: () => string;
}

interface SerialCommandJob {
  effectId: string;
  startedAt: string;
  kind: 'CMD' | 'RESET';
  commandId: string;
  command?: string;
  args?: Record<string, unknown>;
  resolve: (result: EffectExecutionResult) => void;
}

interface PendingCommandWaiter {
  commandId: string;
  acceptReady: boolean;
  resolve: (message: SerialAckMessage | SerialReadyMessage) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface PendingPongWaiter {
  pingId: string;
  resolve: (message: SerialPongMessage) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class SerialOutputConnector
  extends ManagedConnector
  implements OutputConnector<EffectDispatchCommand, EffectExecutionResult>
{
  readonly kind = 'output' as const;
  private readonly logger: Logger;
  private readonly createPortImpl: NonNullable<SerialConnectorDependencies['createPort']>;
  private readonly commandIdFactory: () => string;
  private port: SerialPortLike | null = null;
  private connectPromise: Promise<void> | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttemptCount = 0;
  private stopping = false;
  private opening = false;
  private lineBuffer = '';
  private handshakeStatus: 'idle' | 'pending' | 'ready' | 'failed' = 'idle';
  private readyWaiter:
    | {
        resolve: (message: SerialReadyMessage) => void;
        reject: (err: Error) => void;
        timer: NodeJS.Timeout;
      }
    | null = null;
  private pendingPongWaiter: PendingPongWaiter | null = null;
  private pendingWaiters = new Map<string, PendingCommandWaiter>();
  private queue: SerialCommandJob[] = [];
  private currentJob: SerialCommandJob | null = null;
  private deviceId: string | null = null;
  private supportedCommands: string[] | null = null;
  private resetAvailable = false;
  private lastReadyAt: string | null = null;
  private lastAckAt: string | null = null;
  private lastPongAt: string | null = null;
  private lastErrorMessage: string | null = null;
  private lastSuccessfulOpenAt: string | null = null;

  constructor(
    private readonly cfg: SerialConnectorConfig,
    onHealthChange?: (health: ReturnType<ManagedConnector['getHealth']>) => void,
    deps?: SerialConnectorDependencies
  ) {
    super('serial', 'output', onHealthChange);
    this.logger = deps?.logger ?? consoleBackedLogger();
    this.createPortImpl =
      deps?.createPort ??
      ((options) => new SerialPort({ ...options }) as unknown as SerialPortLike);
    this.commandIdFactory = deps?.commandIdFactory ?? randomUUID;
  }

  async start(): Promise<void> {
    this.stopping = false;
    this.clearReconnectTimer();
    this.resetTransientState();

    if (!this.cfg.enabled) {
      this.setHealth('stopped', 'serial connector disabled', this.healthDetails({
        liveReady: false,
        stubbed: false,
        portOpen: false,
      }));
      return;
    }

    if (this.cfg.dryRun) {
      this.setHealth('healthy', 'serial dry-run connector ready', this.healthDetails({
        liveReady: false,
        stubbed: false,
        portOpen: false,
      }));
      return;
    }

    await this.connectNow('startup');
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearReconnectTimer();
    this.failAllJobs('serial connector stopping');
    this.rejectReadyWaiter(new Error('serial connector stopping'));
    this.rejectPongWaiter(new Error('serial connector stopping'));
    this.rejectPendingCommandWaiters(new Error('serial connector stopping'));

    try {
      if (this.isReadyForCommands() && this.pendingCommandCount() === 0) {
        await this.performDirectReset('shutdown');
      }
    } catch (err) {
      this.logger.warn({ err }, 'serial shutdown reset failed');
    }

    await this.closePort();
    this.resetTransientState();
    this.setHealth('stopped', 'serial connector stopped', this.healthDetails({
      liveReady: false,
      stubbed: false,
      portOpen: false,
    }));
  }

  async execute(command: EffectDispatchCommand): Promise<EffectExecutionResult> {
    const startedAt = new Date().toISOString();
    if (
      !SUPPORTED_SERIAL_EFFECT_KINDS.includes(
        command.intent.kind as (typeof SUPPORTED_SERIAL_EFFECT_KINDS)[number]
      )
    ) {
      return failedResult(
        command.effectId,
        this.id,
        startedAt,
        `unsupported serial effect: ${command.intent.kind}`
      );
    }

    if (!this.cfg.enabled) {
      return completedResult(command.effectId, this.id, startedAt, 'serial connector disabled', {
        queueDepth: this.queue.length,
      }, 'skipped');
    }

    if (this.cfg.dryRun || command.dryRun) {
      return completedResult(
        command.effectId,
        this.id,
        startedAt,
        'serial dry-run execution skipped live transport',
        {
          port: this.cfg.port,
          baudRate: this.cfg.baudRate,
          protocolVersion: this.cfg.protocolVersion,
          queueDepth: this.queue.length,
          maxQueueDepth: this.cfg.queueMaxDepth,
          supportedEffectKinds: [...SUPPORTED_SERIAL_EFFECT_KINDS],
        },
        'dry_run'
      );
    }

    if (!this.isReadyForCommands()) {
      return failedResult(
        command.effectId,
        this.id,
        startedAt,
        'serial hardware is not connected and ready',
        {
          healthStatus: this.getHealth().status,
          portOpen: this.port?.isOpen ?? false,
          handshakeStatus: this.handshakeStatus,
          lastErrorMessage: this.lastErrorMessage,
        }
      );
    }

    if (this.pendingCommandCount() >= this.cfg.queueMaxDepth) {
      return failedResult(
        command.effectId,
        this.id,
        startedAt,
        'serial command queue is full',
        {
          queueDepth: this.queue.length,
          pendingCommandCount: this.pendingCommandCount(),
          maxQueueDepth: this.cfg.queueMaxDepth,
        }
      );
    }

    const job = await new Promise<EffectExecutionResult>((resolve) => {
      this.queue.push({
        effectId: command.effectId,
        startedAt,
        kind: command.intent.kind === 'serial.reset' ? 'RESET' : 'CMD',
        commandId: this.commandIdFactory(),
        ...(command.intent.kind === 'serial.command'
          ? {
              command: command.intent.payload.command,
              args: command.intent.payload.args,
            }
          : {}),
        resolve,
      });
      this.refreshHealth();
      void this.drainQueue();
    });

    return job;
  }

  private async connectNow(reason: 'startup' | 'reconnect'): Promise<void> {
    if (this.stopping || this.cfg.dryRun || !this.cfg.enabled) return;
    if (this.connectPromise) return this.connectPromise;

    this.setHealth(
      reason === 'startup' ? 'starting' : 'degraded',
      reason === 'startup' ? 'opening serial port' : 'reconnecting serial port',
      this.healthDetails({
        liveReady: false,
        stubbed: false,
        portOpen: false,
      })
    );

    this.connectPromise = (async () => {
      try {
        await this.createAndOpenPort();
        await this.performHandshake();
        await this.performPing();
        this.handshakeStatus = 'ready';
        this.reconnectAttemptCount = 0;
        this.lastErrorMessage = null;
        this.refreshHealth('healthy');
      } catch (err) {
        this.handshakeStatus = 'failed';
        const message = normalizeSerialError(err);
        this.lastErrorMessage = message;
        this.logger.warn(
          { err, port: this.cfg.port, reconnectAttemptCount: this.reconnectAttemptCount },
          'serial connector connection failed'
        );
        await this.closePort();
        this.setHealth(classifyConnectFailure(message), 'serial connection failed', this.healthDetails({
          liveReady: false,
          stubbed: false,
          portOpen: false,
        }));
        this.scheduleReconnect(message);
      } finally {
        this.connectPromise = null;
      }
    })();

    return this.connectPromise;
  }

  private async createAndOpenPort(): Promise<void> {
    await this.closePort();
    this.lineBuffer = '';
    const port = this.createPortImpl({
      path: this.cfg.port,
      baudRate: this.cfg.baudRate,
      autoOpen: false,
    });
    this.port = port;
    this.attachPortListeners(port);
    this.opening = true;
    await openPort(port);
    this.opening = false;
    this.lastSuccessfulOpenAt = new Date().toISOString();
    this.logger.info(
      {
        port: this.cfg.port,
        baudRate: this.cfg.baudRate,
      },
      'serial port opened'
    );
  }

  private async closePort(): Promise<void> {
    const port = this.port;
    this.port = null;
    this.opening = false;
    if (!port) return;
    this.detachPortListeners(port);
    if (!port.isOpen) return;
    await closePort(port);
  }

  private attachPortListeners(port: SerialPortLike): void {
    port.off('open', this.handlePortOpen);
    port.off('close', this.handlePortClose);
    port.off('error', this.handlePortError);
    port.off('data', this.handlePortData);
    port.on('open', this.handlePortOpen);
    port.on('close', this.handlePortClose);
    port.on('error', this.handlePortError);
    port.on('data', this.handlePortData);
  }

  private detachPortListeners(port: SerialPortLike): void {
    port.off('open', this.handlePortOpen);
    port.off('close', this.handlePortClose);
    port.off('error', this.handlePortError);
    port.off('data', this.handlePortData);
  }

  private async performHandshake(): Promise<void> {
    const port = this.requireOpenPort();
    this.handshakeStatus = 'pending';
    try {
      const readyPromise = new Promise<SerialReadyMessage>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.readyWaiter = null;
          reject(
            new Error(
              `serial HELLO timed out after ${this.cfg.commandTimeoutMs}ms`
            )
          );
        }, this.cfg.commandTimeoutMs);
        this.readyWaiter = { resolve, reject, timer };
      });
      await writeAndDrain(
        port,
        encodeSerialMessage(
          createSerialHelloMessage('engine', {
            protocolVersion: this.cfg.protocolVersion,
          })
        )
      );
      const ready = await readyPromise;
      this.deviceId = ready.deviceId;
      this.supportedCommands = ready.supportedCommands ?? null;
      this.resetAvailable =
        ready.supportedCommands == null
          ? true
          : ready.supportedCommands.includes('RESET');
      this.lastReadyAt = ready.sentAt;
      this.logger.info(
        {
          deviceId: this.deviceId,
          protocolVersion: ready.protocolVersion,
          supportedCommands: this.supportedCommands,
        },
        'serial READY received'
      );
    } catch (err) {
      this.rejectReadyWaiter(err instanceof Error ? err : new Error(normalizeSerialError(err)));
      throw err;
    }
  }

  private async performPing(): Promise<void> {
    const port = this.requireOpenPort();
    const pingId = this.commandIdFactory();
    try {
      const pongPromise = new Promise<SerialPongMessage>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pendingPongWaiter = null;
          reject(
            new Error(`serial PING timed out after ${this.cfg.commandTimeoutMs}ms`)
          );
        }, this.cfg.commandTimeoutMs);
        this.pendingPongWaiter = { pingId, resolve, reject, timer };
      });
      await writeAndDrain(
        port,
        encodeSerialMessage(
          createSerialPingMessage(pingId, {
            protocolVersion: this.cfg.protocolVersion,
          })
        )
      );
      const pong = await pongPromise;
      this.lastPongAt = pong.sentAt;
    } catch (err) {
      this.rejectPongWaiter(err instanceof Error ? err : new Error(normalizeSerialError(err)));
      throw err;
    }
  }

  private async performDirectReset(reason: 'shutdown'): Promise<void> {
    if (!this.resetAvailable) {
      throw new Error('serial reset is not supported by the connected device');
    }
    const response = await this.sendCommandAndWait(
      createSerialResetMessage(this.commandIdFactory(), {
        protocolVersion: this.cfg.protocolVersion,
      }),
      true
    );
    this.logger.info(
      { reason, responseType: response.type, deviceId: this.deviceId },
      'serial direct reset completed'
    );
  }

  private async drainQueue(): Promise<void> {
    if (this.currentJob || !this.isReadyForCommands() || this.queue.length === 0) return;
    const job = this.queue.shift();
    if (!job) return;
    this.currentJob = job;
    this.refreshHealth();

    let result: EffectExecutionResult;
    try {
      if (job.kind === 'RESET') {
        if (!this.resetAvailable) {
          result = failedResult(
            job.effectId,
            this.id,
            job.startedAt,
            'serial reset is not supported by the connected device',
            {
              deviceId: this.deviceId,
            }
          );
        } else {
          const response = await this.sendCommandAndWait(
            createSerialResetMessage(job.commandId, {
              protocolVersion: this.cfg.protocolVersion,
            }),
            true
          );
          result = completedResult(job.effectId, this.id, job.startedAt, 'serial reset acknowledged', {
            commandId: job.commandId,
            responseType: response.type,
            deviceId: this.deviceId,
          });
        }
      } else {
        const response = await this.sendCommandAndWait(
          createSerialCommandMessage(
            job.commandId,
            job.command ?? 'unknown',
            job.args,
            {
              protocolVersion: this.cfg.protocolVersion,
            }
          ),
          false
        );
        result = completedResult(job.effectId, this.id, job.startedAt, 'serial command acknowledged', {
          commandId: job.commandId,
          command: job.command,
          args: job.args,
          responseType: response.type,
          deviceId: this.deviceId,
        });
      }
    } catch (err) {
      if (err instanceof SerialTimeoutError) {
        const message = err.message;
        this.lastErrorMessage = message;
        result = completedResult(job.effectId, this.id, job.startedAt, message, {
          commandId: job.commandId,
          command: job.command,
          args: job.args,
        }, 'timed_out');
        await this.handleTransportFault(message);
      } else if (err instanceof SerialCommandRejectedError) {
        result = failedResult(job.effectId, this.id, job.startedAt, err.message, {
          commandId: job.commandId,
          command: job.command,
          args: job.args,
          reason: err.reason,
        });
      } else {
        const message = normalizeSerialError(err);
        this.lastErrorMessage = message;
        result = failedResult(job.effectId, this.id, job.startedAt, message, {
          commandId: job.commandId,
          command: job.command,
          args: job.args,
        });
        await this.handleTransportFault(message);
      }
    } finally {
      this.currentJob = null;
      this.refreshHealth();
      job.resolve(result!);
      if (this.queue.length > 0) {
        void this.drainQueue();
      }
    }
  }

  private async sendCommandAndWait(
    message: ReturnType<typeof createSerialCommandMessage> | ReturnType<typeof createSerialResetMessage>,
    acceptReady: boolean
  ): Promise<SerialAckMessage | SerialReadyMessage> {
    const port = this.requireOpenPort();
    const responsePromise = new Promise<SerialAckMessage | SerialReadyMessage>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          this.pendingWaiters.delete(message.commandId);
          reject(
            new SerialTimeoutError(
              `${message.type} ${message.commandId} timed out after ${this.cfg.commandTimeoutMs}ms`
            )
          );
        }, this.cfg.commandTimeoutMs);
        this.pendingWaiters.set(message.commandId, {
          commandId: message.commandId,
          acceptReady,
          resolve,
          reject,
          timer,
        });
      }
    );
    this.logger.info(
      {
        port: this.cfg.port,
        commandType: message.type,
        commandId: message.commandId,
        command: message.type === 'CMD' ? message.command : 'RESET',
        args: message.type === 'CMD' ? message.args : undefined,
      },
      'serial command sending'
    );
    await writeAndDrain(port, encodeSerialMessage(message));
    const response = await responsePromise;
    this.lastAckAt = new Date().toISOString();
    this.lastErrorMessage = null;
    this.refreshHealth('healthy');
    this.logger.info(
      {
        port: this.cfg.port,
        commandId: message.commandId,
        responseType: response.type,
        deviceId: this.deviceId,
      },
      'serial command acknowledged'
    );
    return response;
  }

  private async handleTransportFault(message: string): Promise<void> {
    this.lastErrorMessage = message;
    this.failQueuedOnly(`serial transport fault: ${message}`);
    this.rejectReadyWaiter(new Error(message));
    this.rejectPongWaiter(new Error(message));
    this.rejectPendingCommandWaiters(new Error(message));
    await this.closePort();
    this.handshakeStatus = 'failed';
    this.setHealth('disconnected', 'serial transport fault', this.healthDetails({
      liveReady: false,
      stubbed: false,
      portOpen: false,
    }));
    this.scheduleReconnect(message);
  }

  private failQueuedOnly(message: string): void {
    const completedAt = new Date().toISOString();
    for (const job of this.queue.splice(0)) {
      job.resolve({
        effectId: job.effectId,
        status: 'failed',
        connectorId: this.id,
        startedAt: job.startedAt,
        completedAt,
        durationMs: Date.parse(completedAt) - Date.parse(job.startedAt),
        message,
        details: {
          commandId: job.commandId,
          command: job.command,
          args: job.args,
        },
      });
    }
  }

  private failAllJobs(message: string): void {
    this.failQueuedOnly(message);
  }

  private rejectReadyWaiter(err: Error): void {
    if (!this.readyWaiter) return;
    clearTimeout(this.readyWaiter.timer);
    const waiter = this.readyWaiter;
    this.readyWaiter = null;
    waiter.reject(err);
  }

  private rejectPongWaiter(err: Error): void {
    if (!this.pendingPongWaiter) return;
    clearTimeout(this.pendingPongWaiter.timer);
    const waiter = this.pendingPongWaiter;
    this.pendingPongWaiter = null;
    waiter.reject(err);
  }

  private rejectPendingCommandWaiters(err: Error): void {
    for (const waiter of this.pendingWaiters.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    this.pendingWaiters.clear();
  }

  private resetTransientState(): void {
    this.lineBuffer = '';
    this.queue = [];
    this.currentJob = null;
    this.deviceId = null;
    this.supportedCommands = null;
    this.resetAvailable = false;
    this.handshakeStatus = 'idle';
    this.lastReadyAt = null;
    this.lastAckAt = null;
    this.lastPongAt = null;
    this.lastErrorMessage = null;
  }

  private isReadyForCommands(): boolean {
    return (
      !!this.port &&
      this.port.isOpen &&
      this.handshakeStatus === 'ready'
    );
  }

  private pendingCommandCount(): number {
    return this.queue.length + (this.currentJob ? 1 : 0);
  }

  private requireOpenPort(): SerialPortLike {
    if (!this.port || !this.port.isOpen) {
      throw new Error('serial port is not open');
    }
    return this.port;
  }

  private scheduleReconnect(lastError: string): void {
    if (this.stopping || this.cfg.dryRun || !this.cfg.enabled) return;
    if (this.reconnectTimer) return;
    this.reconnectAttemptCount += 1;
    const delayMs = Math.min(
      this.cfg.reconnectMaxDelayMs,
      this.cfg.reconnectBaseDelayMs * 2 ** Math.max(0, this.reconnectAttemptCount - 1)
    );
    this.setHealth('degraded', `serial reconnect scheduled in ${delayMs}ms`, this.healthDetails({
      liveReady: false,
      stubbed: false,
      portOpen: false,
      reconnectDelayMs: delayMs,
      lastErrorMessage: lastError,
    }));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectNow('reconnect');
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (!this.reconnectTimer) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private refreshHealth(preferredStatus?: 'healthy' | 'degraded'): void {
    if (!this.cfg.enabled) {
      this.setHealth('stopped', 'serial connector disabled', this.healthDetails({
        liveReady: false,
        stubbed: false,
        portOpen: false,
      }));
      return;
    }
    if (this.cfg.dryRun) {
      this.setHealth('healthy', 'serial dry-run connector ready', this.healthDetails({
        liveReady: false,
        stubbed: false,
        portOpen: false,
      }));
      return;
    }
    const portOpen = this.port?.isOpen ?? false;
    if (!portOpen) {
      this.setHealth(
        this.opening ? 'starting' : this.lastErrorMessage ? 'disconnected' : 'starting',
        this.opening ? 'opening serial port' : this.lastErrorMessage ? 'serial port disconnected' : 'waiting for serial port',
        this.healthDetails({
          liveReady: false,
          stubbed: false,
          portOpen: false,
        })
      );
      return;
    }
    if (this.handshakeStatus !== 'ready') {
      this.setHealth(
        this.handshakeStatus === 'failed' ? 'failed' : 'starting',
        this.handshakeStatus === 'failed'
          ? 'serial handshake failed'
          : 'serial handshake pending',
        this.healthDetails({
          liveReady: false,
          stubbed: false,
          portOpen: true,
        })
      );
      return;
    }
    const status = preferredStatus ?? 'healthy';
    this.setHealth(status, 'serial hardware ready', this.healthDetails({
      liveReady: true,
      stubbed: false,
      portOpen: true,
    }));
  }

  private healthDetails(extra?: Record<string, unknown>): Record<string, unknown> {
    return {
      enabled: this.cfg.enabled,
      dryRun: this.cfg.dryRun,
      port: this.cfg.port,
      baudRate: this.cfg.baudRate,
      protocolVersion: this.cfg.protocolVersion,
      safeStartupReset: this.cfg.safeStartupReset,
      audienceCertified: this.cfg.audienceCertified,
      deviceId: this.deviceId,
      portOpen: this.port?.isOpen ?? false,
      handshakeStatus: this.handshakeStatus,
      resetAvailable: this.resetAvailable,
      supportedCommands: this.supportedCommands,
      queueDepth: this.queue.length,
      pendingCommandCount: this.pendingCommandCount(),
      maxQueueDepth: this.cfg.queueMaxDepth,
      lastReadyAt: this.lastReadyAt,
      lastAckAt: this.lastAckAt,
      lastPongAt: this.lastPongAt,
      lastSuccessfulOpenAt: this.lastSuccessfulOpenAt,
      lastErrorMessage: this.lastErrorMessage,
      reconnectAttemptCount: this.reconnectAttemptCount,
      supportedEffectKinds: [...SUPPORTED_SERIAL_EFFECT_KINDS],
      ...extra,
    };
  }

  private readonly handlePortOpen = (): void => {
    this.logger.debug({ port: this.cfg.port }, 'serial port open event');
  };

  private readonly handlePortClose = (error?: Error | null): void => {
    if (this.stopping) return;
    const message = error ? normalizeSerialError(error) : 'serial port closed';
    this.lastErrorMessage = message;
    this.logger.warn({ err: error, port: this.cfg.port }, 'serial port close event');
    void this.handleTransportFault(message);
  };

  private readonly handlePortError = (error: Error): void => {
    if (this.stopping) return;
    this.lastErrorMessage = normalizeSerialError(error);
    this.logger.warn({ err: error, port: this.cfg.port }, 'serial port error event');
  };

  private readonly handlePortData = (chunk: Buffer | string): void => {
    this.lineBuffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk;
    while (true) {
      const newlineIndex = this.lineBuffer.indexOf('\n');
      if (newlineIndex === -1) break;
      const raw = this.lineBuffer.slice(0, newlineIndex).trim();
      this.lineBuffer = this.lineBuffer.slice(newlineIndex + 1);
      if (!raw) continue;
      this.handleSerialLine(raw);
    }
  };

  private handleSerialLine(raw: string): void {
    const parsed = parseSerialDeviceMessage(raw);
    if (!parsed.ok) {
      this.logger.warn(
        { port: this.cfg.port, error: parsed.error, receivedType: parsed.receivedType },
        'serial device sent invalid line'
      );
      return;
    }
    this.handleSerialMessage(parsed.message);
  }

  private handleSerialMessage(message: SerialDeviceMessage): void {
    if (message.type === 'READY') {
      this.deviceId = message.deviceId;
      this.supportedCommands = message.supportedCommands ?? this.supportedCommands;
      this.resetAvailable =
        message.supportedCommands == null
          ? this.resetAvailable || true
          : message.supportedCommands.includes('RESET');
      this.lastReadyAt = message.sentAt;
      if (this.readyWaiter) {
        clearTimeout(this.readyWaiter.timer);
        const waiter = this.readyWaiter;
        this.readyWaiter = null;
        waiter.resolve(message);
        return;
      }
      const resetWaiter = [...this.pendingWaiters.values()].find(
        (waiter) => waiter.acceptReady
      );
      if (resetWaiter) {
        clearTimeout(resetWaiter.timer);
        this.pendingWaiters.delete(resetWaiter.commandId);
        resetWaiter.resolve(message);
        return;
      }
      return;
    }

    if (message.type === 'PONG') {
      this.lastPongAt = message.sentAt;
      if (this.pendingPongWaiter?.pingId === message.pingId) {
        clearTimeout(this.pendingPongWaiter.timer);
        const waiter = this.pendingPongWaiter;
        this.pendingPongWaiter = null;
        waiter.resolve(message);
      }
      return;
    }

    const waiter = this.pendingWaiters.get(message.commandId);
    if (!waiter) {
      this.logger.warn(
        {
          port: this.cfg.port,
          commandId: message.commandId,
          messageType: message.type,
        },
        'serial device responded to an unknown command'
      );
      return;
    }

    clearTimeout(waiter.timer);
    this.pendingWaiters.delete(message.commandId);
    if (message.type === 'ERR') {
      this.logger.warn(
        {
          port: this.cfg.port,
          commandId: message.commandId,
          reason: message.reason,
        },
        'serial device rejected a command'
      );
      waiter.reject(
        new SerialCommandRejectedError(
          `serial device rejected ${message.commandId}: ${message.reason}`,
          message.reason
        )
      );
      return;
    }

    waiter.resolve(message);
  }
}

class SerialTimeoutError extends Error {}

class SerialCommandRejectedError extends Error {
  constructor(message: string, readonly reason: string) {
    super(message);
  }
}

async function openPort(port: SerialPortLike): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    port.open((err) => {
      if (err) {
        reject(err);
        return;
      }
      resolve();
    });
  });
}

async function closePort(port: SerialPortLike): Promise<void> {
  await new Promise<void>((resolve) => {
    port.close((_err) => {
      resolve();
    });
  });
}

async function writeAndDrain(port: SerialPortLike, data: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    port.write(data, (err) => {
      if (err) {
        reject(err);
        return;
      }
      port.drain((drainErr) => {
        if (drainErr) {
          reject(drainErr);
          return;
        }
        resolve();
      });
    });
  });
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

function classifyConnectFailure(message: string): 'failed' | 'degraded' {
  return /protocol|unsupported|version|invalid/i.test(message)
    ? 'failed'
    : 'degraded';
}

function normalizeSerialError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'unknown serial error';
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
