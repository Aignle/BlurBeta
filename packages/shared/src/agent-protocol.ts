/**
 * HTTP wire format between the Streaming PC engine and the Gaming PC agent.
 * All requests are POST/GET JSON; all carry the X-Agent-Secret header.
 */

export const AGENT_SECRET_HEADER = 'x-agent-secret';
export const AGENT_PROTOCOL_VERSION = 2;
export const AGENT_CALLBACK_EVENT_SCHEMA_VERSION = 1;
export const AGENT_SUPPORTED_PLAYBACK_ACK_STATES = [
  'started',
  'queued',
  'rejected',
] as const;

import type { EngineEventSource } from './engine-events.js';

export interface AgentOk<T = unknown> {
  ok: true;
  data: T;
}

export interface AgentErr {
  ok: false;
  code:
    | 'unauthorized'
    | 'invalid_filename'
    | 'file_missing'
    | 'busy'
    | 'playback_failed'
    | 'bad_request'
    | 'internal';
  message: string;
}

export type AgentResponse<T = unknown> = AgentOk<T> | AgentErr;

export interface AgentProtocolDescriptor {
  version: string;
  protocolVersion: number;
  supportedPlaybackAckStates: readonly typeof AGENT_SUPPORTED_PLAYBACK_ACK_STATES[number][];
  callbackEventSchemaVersion: number;
}

// ---------- /ping ----------
export type PingResponse = AgentResponse<{
  pong: true;
  version: string;
  protocol: AgentProtocolDescriptor;
}>;

// ---------- /status ----------
export interface AgentStatus {
  playing: boolean;
  currentFile: string | null;
  queueLength: number;
  cooldownRemainingSeconds: number;
  volume: number;          // 0..1
  startedAt: number | null;
  audioDir: string;
  audioCommand: string;
  audioCommandBinary: string;
  audioCommandAvailable: boolean;
  audioCommandPath: string | null;
  audioCommandMessage: string;
  version: string;
  protocolVersion: number;
  callbackEventSchemaVersion: number;
  supportedPlaybackAckStates: readonly typeof AGENT_SUPPORTED_PLAYBACK_ACK_STATES[number][];
}
export type StatusResponse = AgentResponse<AgentStatus>;

export interface PlaybackTelemetryMeta {
  source: EngineEventSource;
  correlationId: string;
  causationId?: string;
  moduleId?: string;
  actorUserId?: number | null;
  sessionId?: number | null;
}

// ---------- /play ----------
export interface PlayRequest {
  filename: string;
  volume?: number;
  /** Legacy flag. /play no longer preempts; use /test for immediate preemption. */
  allowOverlap?: boolean;
  telemetry?: PlaybackTelemetryMeta;
}

export type PlaybackRejectReason =
  | 'cooldown'
  | 'invalid_request'
  | 'engine_busy'
  | 'unsupported';

export interface StartedPlaybackAck {
  status: 'started';
  playbackId: string;
  startedAt: number;
  preemptedPlaybackId?: string;
}

export interface QueuedPlaybackAck {
  status: 'queued';
  playbackId: string;
  queuedAt: number;
  queuePosition: number;
  estimatedStartAfterMs?: number;
}

export interface RejectedPlaybackAck {
  status: 'rejected';
  reason: PlaybackRejectReason;
}

export type PlaybackAck =
  | StartedPlaybackAck
  | QueuedPlaybackAck
  | RejectedPlaybackAck;

export type PlayResponse = AgentResponse<PlaybackAck>;

// ---------- /stop ----------
export type StopResponse = AgentResponse<{ stopped: boolean }>;

// ---------- /volume ----------
export interface VolumeRequest { value: number }
export type VolumeResponse = AgentResponse<{ value: number }>;

// ---------- /test ----------
export interface TestRequest {
  filename: string;
  telemetry?: PlaybackTelemetryMeta;
}
export type TestResponse = AgentResponse<StartedPlaybackAck>;
