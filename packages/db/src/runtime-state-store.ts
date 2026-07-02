import type {
  ActiveCurseRecord,
  ActiveEffectRecord,
  ConnectorStatusEventRecord,
  CooldownRecord,
  IdempotencyKeyRecord,
  RuntimeStateStore,
} from '@sie/core';
import type { ConnectorHealth } from '@sie/core';
import type { DbClient } from '@sie/core';
import { randomUUID } from 'node:crypto';

export class SqliteRuntimeStateStore implements RuntimeStateStore {
  constructor(private readonly db: DbClient) {}

  upsertCooldown(record: CooldownRecord): void {
    this.db
      .prepare<[string, string, string, string | null, string | null]>(
        `INSERT INTO cooldowns (key, scope, expires_at, reason, metadata_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           scope = excluded.scope,
           expires_at = excluded.expires_at,
           reason = excluded.reason,
           metadata_json = excluded.metadata_json`
      )
      .run(
        record.key,
        record.scope,
        record.expiresAt,
        record.reason ?? null,
        record.metadataJson ?? null
      );
  }

  getCooldown(key: string): CooldownRecord | null {
    const row = this.db
      .prepare<[string], CooldownRow>('SELECT * FROM cooldowns WHERE key = ?')
      .get(key);
    return row ? cooldownFromRow(row) : null;
  }

  listCooldowns(nowIso?: string): CooldownRecord[] {
    const rows = nowIso
      ? this.db
          .prepare<[string], CooldownRow>(
            'SELECT * FROM cooldowns WHERE expires_at > ? ORDER BY expires_at ASC'
          )
          .all(nowIso)
      : this.db.prepare<[], CooldownRow>('SELECT * FROM cooldowns ORDER BY expires_at ASC').all();
    return rows.map(cooldownFromRow);
  }

  clearExpiredCooldowns(nowIso: string): number {
    return this.db
      .prepare<[string]>('DELETE FROM cooldowns WHERE expires_at <= ?')
      .run(nowIso).changes;
  }

  saveActiveEffect(record: ActiveEffectRecord): void {
    this.db
      .prepare<
        [
          string,
          string | null,
          string,
          string,
          string | null,
          string | null,
          string | null,
          string | null,
          string | null,
          string | null,
          string
        ]
      >(
        `INSERT INTO active_effects
           (id, module_id, effect_kind, status, started_at, completed_at, expires_at, correlation_id, payload_json, details_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           module_id = excluded.module_id,
           effect_kind = excluded.effect_kind,
           status = excluded.status,
           started_at = excluded.started_at,
           completed_at = excluded.completed_at,
           expires_at = excluded.expires_at,
           correlation_id = excluded.correlation_id,
           payload_json = excluded.payload_json,
           details_json = excluded.details_json,
           updated_at = excluded.updated_at`
      )
      .run(
        record.id,
        record.moduleId ?? null,
        record.effectKind,
        record.status,
        record.startedAt ?? null,
        record.completedAt ?? null,
        record.expiresAt ?? null,
        record.correlationId ?? null,
        record.payloadJson ?? null,
        record.detailsJson ?? null,
        record.updatedAt ?? new Date().toISOString()
      );
  }

  updateActiveEffectStatus(
    id: string,
    status: string,
    opts?: {
      completedAt?: string | null;
      expiresAt?: string | null;
      detailsJson?: string | null;
      updatedAt?: string | null;
    }
  ): void {
    this.db
      .prepare<[string, string | null, string | null, string | null, string, string]>(
        `UPDATE active_effects
         SET status = ?,
             completed_at = COALESCE(?, completed_at),
             expires_at = COALESCE(?, expires_at),
             details_json = COALESCE(?, details_json),
             updated_at = ?
         WHERE id = ?`
      )
      .run(
        status,
        opts?.completedAt ?? null,
        opts?.expiresAt ?? null,
        opts?.detailsJson ?? null,
        opts?.updatedAt ?? new Date().toISOString(),
        id
      );
  }

  listActiveEffects(): ActiveEffectRecord[] {
    return this.db
      .prepare<[], ActiveEffectRow>(
        `SELECT * FROM active_effects
         WHERE status IN ('requested', 'accepted', 'started')
         ORDER BY updated_at DESC`
      )
      .all()
      .map(activeEffectFromRow);
  }

  listRecentEffectFailures(limit: number): ActiveEffectRecord[] {
    return this.db
      .prepare<[number], ActiveEffectRow>(
        `SELECT * FROM active_effects
         WHERE status IN ('failed', 'timed_out')
         ORDER BY updated_at DESC
         LIMIT ?`
      )
      .all(limit)
      .map(activeEffectFromRow);
  }

  markStaleActiveEffects(nowIso: string, nextStatus: string, note: string): number {
    return this.db
      .prepare<[string, string, string, string]>(
        `UPDATE active_effects
         SET status = ?,
             completed_at = COALESCE(completed_at, ?),
             details_json = ?,
             updated_at = ?
         WHERE status IN ('requested', 'accepted', 'started')`
      )
      .run(nextStatus, nowIso, JSON.stringify({ recoveryNote: note }), nowIso).changes;
  }

  saveActiveCurse(record: ActiveCurseRecord): void {
    this.db
      .prepare<
        [
          string,
          string,
          string | null,
          string,
          string | null,
          string | null,
          string | null,
          string | null,
          string
        ]
      >(
        `INSERT INTO active_curses
           (id, curse_type, target, status, started_at, expires_at, correlation_id, metadata_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           curse_type = excluded.curse_type,
           target = excluded.target,
           status = excluded.status,
           started_at = excluded.started_at,
           expires_at = excluded.expires_at,
           correlation_id = excluded.correlation_id,
           metadata_json = excluded.metadata_json,
           updated_at = excluded.updated_at`
      )
      .run(
        record.id,
        record.curseType,
        record.target ?? null,
        record.status,
        record.startedAt ?? null,
        record.expiresAt ?? null,
        record.correlationId ?? null,
        record.metadataJson ?? null,
        record.updatedAt ?? new Date().toISOString()
      );
  }

  listActiveCurses(): ActiveCurseRecord[] {
    return this.db
      .prepare<[], ActiveCurseRow>(
        `SELECT * FROM active_curses
         WHERE status NOT IN ('expired', 'completed', 'failed', 'cleared')
         ORDER BY updated_at DESC`
      )
      .all()
      .map(activeCurseFromRow);
  }

  expireActiveCurses(nowIso: string, nextStatus: string): number {
    return this.db
      .prepare<[string, string, string]>(
        `UPDATE active_curses
         SET status = ?, expires_at = COALESCE(expires_at, ?), updated_at = ?
         WHERE status NOT IN ('expired', 'completed', 'failed', 'cleared')`
      )
      .run(nextStatus, nowIso, nowIso).changes;
  }

  rememberIdempotencyKey(record: IdempotencyKeyRecord): boolean {
    const active = this.db
      .prepare<[string, string], { key: string }>(
        'SELECT key FROM idempotency_keys WHERE key = ? AND expires_at > ?'
      )
      .get(record.key, record.firstSeenAt);
    if (active) return false;
    this.db
      .prepare<[string, string, string, string, string | null]>(
        `INSERT INTO idempotency_keys (key, source, first_seen_at, expires_at, correlation_id)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           source = excluded.source,
           first_seen_at = excluded.first_seen_at,
           expires_at = excluded.expires_at,
           correlation_id = excluded.correlation_id`
      )
      .run(
        record.key,
        record.source,
        record.firstSeenAt,
        record.expiresAt,
        record.correlationId ?? null
      );
    return true;
  }

  hasIdempotencyKey(key: string, nowIso = new Date().toISOString()): boolean {
    return !!this.db
      .prepare<[string, string], { key: string }>(
        'SELECT key FROM idempotency_keys WHERE key = ? AND expires_at > ?'
      )
      .get(key, nowIso);
  }

  clearExpiredIdempotencyKeys(nowIso: string): number {
    return this.db
      .prepare<[string]>('DELETE FROM idempotency_keys WHERE expires_at <= ?')
      .run(nowIso).changes;
  }

  recordConnectorHealthTransition(health: ConnectorHealth): void {
    this.db
      .prepare<[string, string, string, string, string | null, string | null]>(
        `INSERT INTO connector_status_events
           (id, connector_id, status, occurred_at, message, details_json)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        `${health.connectorId}:${health.since}:${health.status}:${randomUUID()}`,
        health.connectorId,
        health.status,
        health.since,
        health.message ?? null,
        health.details ? JSON.stringify(health.details) : null
      );
  }

  getConnectorHealth(): ConnectorHealth[] {
    return this.db
      .prepare<[], ConnectorHealthRow>(
        `SELECT connector_id, status, occurred_at, message, details_json
         FROM connector_status_events
         WHERE rowid IN (
           SELECT MAX(rowid)
           FROM connector_status_events
           GROUP BY connector_id
         )
         ORDER BY connector_id ASC`
      )
      .all()
      .map((row) => ({
        connectorId: row.connector_id,
        status: row.status as ConnectorHealth['status'],
        since: row.occurred_at,
        ...(row.message ? { message: row.message } : {}),
        ...(row.details_json ? { details: safeJson(row.details_json) } : {}),
      }));
  }

  listConnectorStatusEvents(limit: number): ConnectorStatusEventRecord[] {
    return this.db
      .prepare<[number], ConnectorStatusEventRow>(
        `SELECT * FROM connector_status_events
         ORDER BY occurred_at DESC
         LIMIT ?`
      )
      .all(limit)
      .map((row) => ({
        id: row.id,
        connectorId: row.connector_id,
        status: row.status,
        occurredAt: row.occurred_at,
        message: row.message,
        detailsJson: row.details_json,
      }));
  }
}

interface CooldownRow {
  key: string;
  scope: string;
  expires_at: string;
  reason: string | null;
  metadata_json: string | null;
}

interface ActiveEffectRow {
  id: string;
  module_id: string | null;
  effect_kind: string;
  status: string;
  started_at: string | null;
  completed_at: string | null;
  expires_at: string | null;
  correlation_id: string | null;
  payload_json: string | null;
  details_json: string | null;
  updated_at: string;
}

interface ActiveCurseRow {
  id: string;
  curse_type: string;
  target: string | null;
  status: string;
  started_at: string | null;
  expires_at: string | null;
  correlation_id: string | null;
  metadata_json: string | null;
  updated_at: string;
}

interface ConnectorHealthRow {
  connector_id: string;
  status: string;
  occurred_at: string;
  message: string | null;
  details_json: string | null;
}

interface ConnectorStatusEventRow extends ConnectorHealthRow {
  id: string;
}

function cooldownFromRow(row: CooldownRow): CooldownRecord {
  return {
    key: row.key,
    scope: row.scope,
    expiresAt: row.expires_at,
    reason: row.reason,
    metadataJson: row.metadata_json,
  };
}

function activeEffectFromRow(row: ActiveEffectRow): ActiveEffectRecord {
  return {
    id: row.id,
    moduleId: row.module_id,
    effectKind: row.effect_kind,
    status: row.status,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    expiresAt: row.expires_at,
    correlationId: row.correlation_id,
    payloadJson: row.payload_json,
    detailsJson: row.details_json,
    updatedAt: row.updated_at,
  };
}

function activeCurseFromRow(row: ActiveCurseRow): ActiveCurseRecord {
  return {
    id: row.id,
    curseType: row.curse_type,
    target: row.target,
    status: row.status,
    startedAt: row.started_at,
    expiresAt: row.expires_at,
    correlationId: row.correlation_id,
    metadataJson: row.metadata_json,
    updatedAt: row.updated_at,
  };
}

function safeJson(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { raw };
  }
}
