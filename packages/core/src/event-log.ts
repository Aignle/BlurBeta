import type { EngineEvent } from '@sie/shared';
import type { DbClient } from './module.js';

export type EventLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface EventLogEntryInput {
  level: EventLogLevel;
  module: string;
  event: string;
  data?: unknown;
  actorUserId?: number | null;
}

export function writeEventLog(db: DbClient, entry: EventLogEntryInput): void {
  db.prepare<[string, string, string, string | null, number | null]>(
    `INSERT INTO event_logs (level, module, event, data_json, actor_user_id)
     VALUES (?, ?, ?, ?, ?)`
  ).run(
    entry.level,
    entry.module,
    entry.event,
    entry.data == null ? null : JSON.stringify(entry.data),
    entry.actorUserId ?? null
  );
}

export function emitEngineEvent(db: DbClient, event: EngineEvent): void {
  const actorUserId = extractActorUserId(event);
  writeEventLog(db, {
    level: levelForEvent(event),
    module: event.moduleId ?? 'engine',
    event: event.type,
    data: event,
    actorUserId: actorUserId ?? null,
  });
}

function extractActorUserId(event: EngineEvent): number | null | undefined {
  const payload = event.payload as unknown as Record<string, unknown>;
  const raw = payload.actorUserId;
  return typeof raw === 'number' ? raw : null;
}

function levelForEvent(event: EngineEvent): EventLogLevel {
  if (event.type.endsWith('.failed')) return 'error';
  if (event.type === 'playback.preempted') return 'warn';
  if (event.type === 'connector.status') {
    const status = event.payload.status;
    if (status === 'failed') return 'error';
    if (status === 'degraded' || status === 'disconnected') return 'warn';
  }
  return 'info';
}
