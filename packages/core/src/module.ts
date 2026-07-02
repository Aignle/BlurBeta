/**
 * The Module interface — the contract every plugin implements.
 *
 * A module is given a ModuleContext at startup. It uses the context's clients
 * and registries (db, discord, commands, events, effects, runtime) to wire
 * itself up.
 * It does NOT import the engine package; the engine imports modules.
 */

import type { FastifyInstance } from 'fastify';
import type {
  EffectExecutionResult,
  EffectIntent,
  EngineEventSource,
  PlaybackAck,
  PlaybackTelemetryMeta,
  StartedPlaybackAck,
} from '@sie/shared';
import type { CommandRegistry } from './command-registry.js';
import type { EventBus } from './event-bus.js';
import type { Logger } from './logger.js';
import type { RuntimeStateStore } from './runtime-state.js';

export interface Migration {
  /** Stable id, e.g. "walkon_001_init". Used to skip migrations already applied. */
  id: string;
  sql: string;
}

/**
 * Minimal interface the engine exposes to modules. Concrete clients and router
 * implementations live in apps/engine but are typed here so modules don't
 * depend on engine internals or transport implementations.
 */
export interface DbClient {
  /** Run a statement that returns no rows. */
  exec(sql: string): void;
  /** Prepared statement helpers. */
  prepare<TParams extends unknown[] = unknown[], TRow = unknown>(
    sql: string
  ): {
    run(...params: TParams): { changes: number; lastInsertRowid: number | bigint };
    get(...params: TParams): TRow | undefined;
    all(...params: TParams): TRow[];
  };
  transaction<T>(fn: () => T): T;
}

export interface AgentClient {
  ping(): Promise<boolean>;
  pingInfo(): Promise<{
    version: string;
    protocolVersion: number;
    supportedPlaybackAckStates: readonly string[];
    callbackEventSchemaVersion: number;
    legacyShape?: boolean;
    authAccepted?: boolean;
  } | null>;
  play(
    filename: string,
    opts?: {
      volume?: number;
      allowOverlap?: boolean;
      telemetry?: PlaybackTelemetryMeta;
    }
  ): Promise<{
    ok: boolean;
    ack?: PlaybackAck;
    status?: PlaybackAck['status'];
    playbackId?: string;
    code?: string;
    message?: string;
    reason?: 'cooldown' | 'invalid_request' | 'engine_busy' | 'unsupported';
    queuePosition?: number;
    queuedAt?: number;
    startedAt?: number;
    attempts?: number;
    retried?: boolean;
  }>;
  stop(): Promise<void>;
  test(
    filename: string,
    opts?: {
      telemetry?: PlaybackTelemetryMeta;
    }
  ): Promise<{
    ok: boolean;
    ack?: StartedPlaybackAck;
    code?: string;
    message?: string;
  }>;
  status(): Promise<{
    playing: boolean;
    currentFile: string | null;
    queueLength: number;
    cooldownRemainingSeconds: number;
    audioCommand?: string;
    audioCommandBinary?: string;
    audioCommandAvailable?: boolean;
    audioCommandPath?: string | null;
    audioCommandMessage?: string;
    version?: string;
    protocolVersion?: number;
    callbackEventSchemaVersion?: number;
    supportedPlaybackAckStates?: readonly string[];
  } | null>;
}

export interface DiscordClient {
  /** Posts a plain or embed message via the configured webhook. No-op if not configured. */
  postWebhook(payload: { content?: string; embeds?: unknown[] }): Promise<void>;
}

export interface SettingsStore {
  get<T = unknown>(module: string, key: string, fallback: T): T;
  set(module: string, key: string, value: unknown): void;
}

export interface EffectDispatchOptions {
  source: EngineEventSource;
  correlationId?: string;
  causationId?: string;
  moduleId?: string;
  actorUserId?: number | null;
  sessionId?: number | null;
  dryRun?: boolean;
  expiresAt?: string;
}

export interface EffectDispatcher {
  dispatch(intent: EffectIntent, opts: EffectDispatchOptions): Promise<EffectExecutionResult>;
}

export interface ModuleContext {
  logger: Logger;
  db: DbClient;
  discord: DiscordClient;
  settings: SettingsStore;
  commands: CommandRegistry;
  events: EventBus;
  effects: EffectDispatcher;
  runtime: RuntimeStateStore;
  /**
   * Lookup current stream_session id, or null if no session is active.
   * Implemented by the engine; modules read it as needed.
   */
  currentSessionId(): number | null;
}

export interface Module {
  /** Globally unique module id (matches the package folder name by convention). */
  id: string;
  /** Human label for the dashboard. */
  name: string;
  /** Migrations applied at startup, in order. */
  migrations?: Migration[];
  /** One-time setup after migrations + ctx are available. */
  init?(ctx: ModuleContext): Promise<void> | void;
  /** Register chat command handlers. */
  registerCommands?(ctx: ModuleContext): void;
  /** Register HTTP routes (mounted under /api/<id> by convention). */
  registerRoutes?(ctx: ModuleContext, app: FastifyInstance): void;
  /** Subscribe to EventBus events. */
  registerEvents?(ctx: ModuleContext): void;
  /** Optional cleanup. */
  shutdown?(): Promise<void> | void;
}
