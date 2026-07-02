import OBSWebSocket, { type OBSWebSocketError } from 'obs-websocket-js';
import type { Logger } from '@sie/core';
import type { EffectDispatchCommand, EffectExecutionResult } from '@sie/shared';
import type { OutputConnector } from '@sie/core';
import { ManagedConnector } from '../base.js';

const SUPPORTED_OBS_EFFECT_KINDS = [
  'obs.sceneItem.setVisible',
  'obs.sourceFilter.setEnabled',
  'obs.reset',
] as const;

export interface ObsSceneItemResetPlanEntry {
  sceneName: string;
  sourceName: string;
  visible: boolean;
}

export interface ObsFilterResetPlanEntry {
  sourceName: string;
  filterName: string;
  enabled: boolean;
}

export interface ObsConnectorConfig {
  enabled: boolean;
  dryRun: boolean;
  url: string;
  password: string;
  reconnectBaseDelayMs: number;
  reconnectMaxDelayMs: number;
  connectTimeoutMs: number;
  requestTimeoutMs: number;
  resetSceneItems: ObsSceneItemResetPlanEntry[];
  resetFilters: ObsFilterResetPlanEntry[];
}

export interface ObsWebSocketLike {
  connect(
    url?: string,
    password?: string
  ): Promise<{
    obsWebSocketVersion?: string;
    negotiatedRpcVersion?: number;
  }>;
  disconnect(): Promise<void>;
  call(requestType: string, requestData?: Record<string, unknown>): Promise<any>;
  on(event: 'ConnectionOpened', listener: () => void): this;
  on(event: 'ConnectionClosed', listener: (error: OBSWebSocketError) => void): this;
  on(event: 'ConnectionError', listener: (error: OBSWebSocketError) => void): this;
  off(event: 'ConnectionOpened', listener: () => void): this;
  off(event: 'ConnectionClosed', listener: (error: OBSWebSocketError) => void): this;
  off(event: 'ConnectionError', listener: (error: OBSWebSocketError) => void): this;
}

interface ObsVersionInfo {
  obsVersion?: string;
  obsWebSocketVersion?: string;
  negotiatedRpcVersion?: number;
}

interface ObsConnectorDependencies {
  createClient?: () => ObsWebSocketLike;
  logger?: Logger;
}

export class ObsOutputConnector
  extends ManagedConnector
  implements OutputConnector<EffectDispatchCommand, EffectExecutionResult>
{
  readonly kind = 'output' as const;
  private readonly client: ObsWebSocketLike;
  private readonly logger: Logger;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttemptCount = 0;
  private stopping = false;
  private connectPromise: Promise<void> | null = null;
  private connected = false;
  private hadSuccessfulConnection = false;
  private lastSuccessfulConnectionAt: string | null = null;
  private lastErrorMessage: string | null = null;
  private versionInfo: ObsVersionInfo = {};

  constructor(
    private readonly cfg: ObsConnectorConfig,
    onHealthChange?: (health: ReturnType<ManagedConnector['getHealth']>) => void,
    deps?: ObsConnectorDependencies
  ) {
    super('obs', 'output', onHealthChange);
    this.client = deps?.createClient?.() ?? new OBSWebSocket();
    this.logger = deps?.logger ?? consoleBackedLogger();
  }

  async start(): Promise<void> {
    this.stopping = false;
    this.clearReconnectTimer();
    try {
      this.validateResetPlan();
    } catch (err) {
      this.lastErrorMessage = normalizeObsError(err);
      this.setHealth('failed', 'OBS reset plan is invalid', this.healthDetails({
        liveReady: false,
        stubbed: false,
      }));
      return;
    }
    if (!this.cfg.enabled) {
      this.setHealth('stopped', 'OBS connector disabled', this.healthDetails({
        liveReady: false,
        stubbed: false,
      }));
      return;
    }
    if (this.cfg.dryRun) {
      this.setHealth('healthy', 'OBS dry-run connector ready', this.healthDetails({
        liveReady: false,
        stubbed: false,
      }));
      return;
    }

    this.attachEventHandlers();
    await this.connectNow('startup');
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearReconnectTimer();
    this.detachEventHandlers();
    this.connected = false;
    this.connectPromise = null;
    try {
      await this.client.disconnect();
    } catch (err) {
      this.logger.warn({ err }, 'OBS disconnect failed during stop');
    }
    this.setHealth('stopped', 'OBS connector stopped', this.healthDetails({
      liveReady: false,
      stubbed: false,
    }));
  }

  async execute(command: EffectDispatchCommand): Promise<EffectExecutionResult> {
    const startedAt = new Date().toISOString();
    if (!SUPPORTED_OBS_EFFECT_KINDS.includes(command.intent.kind as typeof SUPPORTED_OBS_EFFECT_KINDS[number])) {
      return failedResult(
        command.effectId,
        this.id,
        startedAt,
        `unsupported OBS effect: ${command.intent.kind}`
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
        message: 'OBS dry-run execution skipped live transport',
        details: {
          intent: command.intent.kind,
          dryRun: true,
          liveReady: false,
          supportedEffectKinds: [...SUPPORTED_OBS_EFFECT_KINDS],
        },
      };
    }

    if (!this.connected) {
      return failedResult(
        command.effectId,
        this.id,
        startedAt,
        'OBS is not connected',
        {
          healthStatus: this.getHealth().status,
          lastErrorMessage: this.lastErrorMessage,
          reconnectAttemptCount: this.reconnectAttemptCount,
        }
      );
    }

    try {
      if (command.intent.kind === 'obs.sceneItem.setVisible') {
        await this.executeSceneItemVisibility(command.intent.payload);
        return completedResult(command.effectId, this.id, startedAt, 'OBS scene item visibility updated', {
          sceneName: command.intent.payload.sceneName,
          sourceName: command.intent.payload.sourceName,
          visible: command.intent.payload.visible,
        });
      }

      if (command.intent.kind === 'obs.sourceFilter.setEnabled') {
        await this.executeFilterToggle(command.intent.payload);
        return completedResult(command.effectId, this.id, startedAt, 'OBS source filter updated', {
          sourceName: command.intent.payload.sourceName,
          filterName: command.intent.payload.filterName,
          enabled: command.intent.payload.enabled,
        });
      }

      const resetSummary = await this.executeResetPlan();
      return completedResult(command.effectId, this.id, startedAt, 'OBS reset plan applied', resetSummary);
    } catch (err) {
      const message = normalizeObsError(err);
      this.lastErrorMessage = message;
      this.logger.error(
        { err, effectKind: command.intent.kind },
        'OBS effect execution failed'
      );
      return failedResult(command.effectId, this.id, startedAt, message, {
        effectKind: command.intent.kind,
      });
    }
  }

  private async executeSceneItemVisibility(payload: {
    sceneName: string;
    sourceName: string;
    visible: boolean;
  }): Promise<void> {
    const sceneItemLookup = await this.callWithTimeout('GetSceneItemId', {
      sceneName: payload.sceneName,
      sourceName: payload.sourceName,
    });
    if (
      !sceneItemLookup ||
      typeof sceneItemLookup.sceneItemId !== 'number'
    ) {
      throw new Error(
        `OBS scene item not found: ${payload.sceneName}/${payload.sourceName}`
      );
    }
    await this.callWithTimeout('SetSceneItemEnabled', {
      sceneName: payload.sceneName,
      sceneItemId: sceneItemLookup.sceneItemId,
      sceneItemEnabled: payload.visible,
    });
  }

  private async executeFilterToggle(payload: {
    sourceName: string;
    filterName: string;
    enabled: boolean;
  }): Promise<void> {
    await this.callWithTimeout('SetSourceFilterEnabled', {
      sourceName: payload.sourceName,
      filterName: payload.filterName,
      filterEnabled: payload.enabled,
    });
  }

  private async executeResetPlan(): Promise<Record<string, unknown>> {
    const appliedSceneItems: ObsSceneItemResetPlanEntry[] = [];
    const appliedFilters: ObsFilterResetPlanEntry[] = [];

    for (const item of this.cfg.resetSceneItems) {
      validateSceneItemResetPlanEntry(item);
      await this.executeSceneItemVisibility(item);
      appliedSceneItems.push(item);
    }

    for (const filter of this.cfg.resetFilters) {
      validateFilterResetPlanEntry(filter);
      await this.executeFilterToggle(filter);
      appliedFilters.push(filter);
    }

    this.logger.info(
      {
        sceneItemResetCount: appliedSceneItems.length,
        filterResetCount: appliedFilters.length,
      },
      'OBS reset plan applied'
    );

    return {
      sceneItemResetCount: appliedSceneItems.length,
      filterResetCount: appliedFilters.length,
      resetSceneItems: appliedSceneItems,
      resetFilters: appliedFilters,
    };
  }

  private validateResetPlan(): void {
    for (const item of this.cfg.resetSceneItems) {
      validateSceneItemResetPlanEntry(item);
    }
    for (const filter of this.cfg.resetFilters) {
      validateFilterResetPlanEntry(filter);
    }
  }

  private async connectNow(reason: 'startup' | 'reconnect'): Promise<void> {
    if (this.stopping || this.cfg.dryRun || !this.cfg.enabled) return;
    if (this.connectPromise) return this.connectPromise;

    this.setHealth(
      reason === 'startup' ? 'starting' : 'degraded',
      reason === 'startup' ? 'connecting to OBS websocket' : 'reconnecting to OBS websocket',
      this.healthDetails({
        liveReady: false,
        stubbed: false,
      })
    );

    this.connectPromise = (async () => {
      try {
        const info = await withTimeout(
          this.client.connect(
            this.cfg.url,
            this.cfg.password || undefined
          ),
          this.cfg.connectTimeoutMs,
          `OBS connection timed out after ${this.cfg.connectTimeoutMs}ms`
        );
        const version = await this.callWithTimeout('GetVersion', {});
        this.connected = true;
        this.hadSuccessfulConnection = true;
        this.lastSuccessfulConnectionAt = new Date().toISOString();
        this.lastErrorMessage = null;
        this.reconnectAttemptCount = 0;
        this.versionInfo = {
          obsVersion: version?.obsVersion,
          obsWebSocketVersion:
            version?.obsWebSocketVersion ?? info?.obsWebSocketVersion,
          negotiatedRpcVersion: info?.negotiatedRpcVersion,
        };
        this.logger.info(
          {
            url: this.cfg.url,
            obsVersion: this.versionInfo.obsVersion,
            obsWebSocketVersion: this.versionInfo.obsWebSocketVersion,
          },
          'OBS websocket connected'
        );
        this.setHealth('healthy', 'OBS websocket connected', this.healthDetails({
          liveReady: true,
          stubbed: false,
        }));
      } catch (err) {
        const message = normalizeObsError(err);
        this.connected = false;
        this.lastErrorMessage = message;
        const connectStatus = classifyObsConnectError(message);
        this.logger.warn(
          { err, url: this.cfg.url, reconnectAttemptCount: this.reconnectAttemptCount },
          'OBS websocket connection failed'
        );
        this.setHealth(connectStatus, 'OBS websocket connection failed', this.healthDetails({
          liveReady: false,
          stubbed: false,
        }));
        this.scheduleReconnect(message);
      } finally {
        this.connectPromise = null;
      }
    })();

    return this.connectPromise;
  }

  private scheduleReconnect(lastError: string): void {
    if (this.stopping || this.cfg.dryRun || !this.cfg.enabled) return;
    if (this.reconnectTimer) return;
    this.reconnectAttemptCount += 1;
    const delayMs = Math.min(
      this.cfg.reconnectMaxDelayMs,
      this.cfg.reconnectBaseDelayMs * 2 ** Math.max(0, this.reconnectAttemptCount - 1)
    );
    this.setHealth('degraded', `OBS reconnect scheduled in ${delayMs}ms`, this.healthDetails({
      liveReady: false,
      stubbed: false,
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

  private attachEventHandlers(): void {
    this.client.off('ConnectionOpened', this.handleConnectionOpened);
    this.client.off('ConnectionClosed', this.handleConnectionClosed);
    this.client.off('ConnectionError', this.handleConnectionError);
    this.client.on('ConnectionOpened', this.handleConnectionOpened);
    this.client.on('ConnectionClosed', this.handleConnectionClosed);
    this.client.on('ConnectionError', this.handleConnectionError);
  }

  private detachEventHandlers(): void {
    this.client.off('ConnectionOpened', this.handleConnectionOpened);
    this.client.off('ConnectionClosed', this.handleConnectionClosed);
    this.client.off('ConnectionError', this.handleConnectionError);
  }

  private readonly handleConnectionOpened = (): void => {
    this.logger.debug({ url: this.cfg.url }, 'OBS websocket socket opened');
  };

  private readonly handleConnectionClosed = (error: OBSWebSocketError): void => {
    if (this.stopping) return;
    this.connected = false;
    const message = normalizeObsError(error);
    this.lastErrorMessage = message;
    this.logger.warn({ err: error, url: this.cfg.url }, 'OBS websocket connection closed');
    this.setHealth('disconnected', 'OBS websocket connection closed', this.healthDetails({
      liveReady: false,
      stubbed: false,
      lastErrorMessage: message,
    }));
    this.scheduleReconnect(message);
  };

  private readonly handleConnectionError = (error: OBSWebSocketError): void => {
    if (this.stopping) return;
    const message = normalizeObsError(error);
    this.lastErrorMessage = message;
    this.logger.warn({ err: error, url: this.cfg.url }, 'OBS websocket error');
    if (!this.connected && !this.reconnectTimer && !this.connectPromise) {
      this.setHealth(classifyObsConnectError(message), 'OBS websocket error', this.healthDetails({
        liveReady: false,
        stubbed: false,
        lastErrorMessage: message,
      }));
      this.scheduleReconnect(message);
    }
  };

  private async callWithTimeout(
    requestType: string,
    requestData?: Record<string, unknown>
  ): Promise<any> {
    return withTimeout(
      this.client.call(requestType, requestData),
      this.cfg.requestTimeoutMs,
      `OBS request ${requestType} timed out after ${this.cfg.requestTimeoutMs}ms`
    );
  }

  private healthDetails(extra?: Record<string, unknown>): Record<string, unknown> {
    return {
      enabled: this.cfg.enabled,
      dryRun: this.cfg.dryRun,
      url: this.cfg.url,
      passwordConfigured: this.cfg.password.length > 0,
      lastSuccessfulConnectionAt: this.lastSuccessfulConnectionAt,
      lastErrorMessage: this.lastErrorMessage,
      reconnectAttemptCount: this.reconnectAttemptCount,
      supportedEffectKinds: [...SUPPORTED_OBS_EFFECT_KINDS],
      obsVersion: this.versionInfo.obsVersion,
      obsWebSocketVersion: this.versionInfo.obsWebSocketVersion,
      negotiatedRpcVersion: this.versionInfo.negotiatedRpcVersion,
      resetSceneItemCount: this.cfg.resetSceneItems.length,
      resetFilterCount: this.cfg.resetFilters.length,
      ...extra,
    };
  }
}

function validateSceneItemResetPlanEntry(
  entry: ObsSceneItemResetPlanEntry
): void {
  if (
    !entry ||
    typeof entry.sceneName !== 'string' ||
    typeof entry.sourceName !== 'string' ||
    typeof entry.visible !== 'boolean'
  ) {
    throw new Error('Invalid OBS scene-item reset plan entry');
  }
}

function validateFilterResetPlanEntry(entry: ObsFilterResetPlanEntry): void {
  if (
    !entry ||
    typeof entry.sourceName !== 'string' ||
    typeof entry.filterName !== 'string' ||
    typeof entry.enabled !== 'boolean'
  ) {
    throw new Error('Invalid OBS filter reset plan entry');
  }
}

function completedResult(
  effectId: string,
  connectorId: string,
  startedAt: string,
  message: string,
  details?: Record<string, unknown>
): EffectExecutionResult {
  const completedAt = new Date().toISOString();
  return {
    effectId,
    status: 'completed',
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
  const completedAt = new Date().toISOString();
  return {
    effectId,
    status: 'failed',
    connectorId,
    startedAt,
    completedAt,
    durationMs: Date.parse(completedAt) - Date.parse(startedAt),
    message,
    details,
  };
}

function classifyObsConnectError(message: string): 'failed' | 'degraded' {
  return /auth|password|identify|unauthorized/i.test(message)
    ? 'failed'
    : 'degraded';
}

function normalizeObsError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'unknown OBS error';
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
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
