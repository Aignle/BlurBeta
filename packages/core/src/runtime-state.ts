import type { ConnectorHealth } from './connector.js';

export interface CooldownRecord {
  key: string;
  scope: string;
  expiresAt: string;
  reason?: string | null;
  metadataJson?: string | null;
}

export interface ActiveEffectRecord {
  id: string;
  moduleId?: string | null;
  effectKind: string;
  status: string;
  startedAt?: string | null;
  completedAt?: string | null;
  expiresAt?: string | null;
  correlationId?: string | null;
  payloadJson?: string | null;
  detailsJson?: string | null;
  updatedAt?: string | null;
}

export interface ActiveCurseRecord {
  id: string;
  curseType: string;
  target?: string | null;
  status: string;
  startedAt?: string | null;
  expiresAt?: string | null;
  correlationId?: string | null;
  metadataJson?: string | null;
  updatedAt?: string | null;
}

export interface IdempotencyKeyRecord {
  key: string;
  source: string;
  firstSeenAt: string;
  expiresAt: string;
  correlationId?: string | null;
}

export interface ConnectorStatusEventRecord {
  id: string;
  connectorId: string;
  status: string;
  occurredAt: string;
  message?: string | null;
  detailsJson?: string | null;
}

export interface RuntimeStateStore {
  upsertCooldown(record: CooldownRecord): void;
  getCooldown(key: string): CooldownRecord | null;
  listCooldowns(nowIso?: string): CooldownRecord[];
  clearExpiredCooldowns(nowIso: string): number;

  saveActiveEffect(record: ActiveEffectRecord): void;
  updateActiveEffectStatus(
    id: string,
    status: string,
    opts?: {
      completedAt?: string | null;
      expiresAt?: string | null;
      detailsJson?: string | null;
      updatedAt?: string | null;
    }
  ): void;
  listActiveEffects(): ActiveEffectRecord[];
  listRecentEffectFailures(limit: number): ActiveEffectRecord[];
  markStaleActiveEffects(nowIso: string, nextStatus: string, note: string): number;

  saveActiveCurse(record: ActiveCurseRecord): void;
  listActiveCurses(): ActiveCurseRecord[];
  expireActiveCurses(nowIso: string, nextStatus: string): number;

  rememberIdempotencyKey(record: IdempotencyKeyRecord): boolean;
  hasIdempotencyKey(key: string, nowIso?: string): boolean;
  clearExpiredIdempotencyKeys(nowIso: string): number;

  recordConnectorHealthTransition(health: ConnectorHealth): void;
  getConnectorHealth(): ConnectorHealth[];
  listConnectorStatusEvents(limit: number): ConnectorStatusEventRecord[];
}
