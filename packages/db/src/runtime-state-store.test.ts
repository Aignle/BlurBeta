import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getLogger } from '@sie/core';
import { BetterSqliteClient } from './client.js';
import { applyMigrations, getCoreMigrations } from './migrations.js';
import { SqliteRuntimeStateStore } from './runtime-state-store.js';

describe('SqliteRuntimeStateStore', () => {
  it('preserves unexpired cooldowns across restart', async () => {
    const fixture = makeFixture();
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    fixture.store.upsertCooldown({
      key: 'walkon:user:1',
      scope: 'walkon',
      expiresAt,
    });
    fixture.db.close();

    const reopened = openFixture(fixture.dir);
    expect(reopened.store.getCooldown('walkon:user:1')?.expiresAt).toBe(expiresAt);
    reopened.db.close();
    cleanupFixture(fixture.dir);
  });

  it('clears expired cooldowns and idempotency keys', () => {
    const fixture = makeFixture();
    fixture.store.upsertCooldown({
      key: 'expired',
      scope: 'test',
      expiresAt: '2000-01-01T00:00:00.000Z',
    });
    fixture.store.rememberIdempotencyKey({
      key: 'dup-1',
      source: 'test',
      firstSeenAt: '2000-01-01T00:00:00.000Z',
      expiresAt: '2000-01-01T00:00:01.000Z',
    });

    expect(fixture.store.clearExpiredCooldowns('2000-01-02T00:00:00.000Z')).toBe(1);
    expect(fixture.store.clearExpiredIdempotencyKeys('2000-01-02T00:00:00.000Z')).toBe(1);
    cleanup(fixture);
  });

  it('suppresses duplicate idempotency keys until they expire', () => {
    const fixture = makeFixture();
    const first = fixture.store.rememberIdempotencyKey({
      key: 'event-1',
      source: 'test',
      firstSeenAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-01-01T00:10:00.000Z',
      correlationId: 'corr-1',
    });
    const second = fixture.store.rememberIdempotencyKey({
      key: 'event-1',
      source: 'test',
      firstSeenAt: '2026-01-01T00:01:00.000Z',
      expiresAt: '2026-01-01T00:10:00.000Z',
      correlationId: 'corr-1',
    });

    expect(first).toBe(true);
    expect(second).toBe(false);
    cleanup(fixture);
  });

  it('records connector health transitions', () => {
    const fixture = makeFixture();
    fixture.store.recordConnectorHealthTransition({
      connectorId: 'obs',
      status: 'starting',
      since: '2026-01-01T00:00:00.000Z',
    });
    fixture.store.recordConnectorHealthTransition({
      connectorId: 'obs',
      status: 'healthy',
      since: '2026-01-01T00:00:01.000Z',
      message: 'ready',
    });

    expect(fixture.store.getConnectorHealth()).toEqual([
      {
        connectorId: 'obs',
        status: 'healthy',
        since: '2026-01-01T00:00:01.000Z',
        message: 'ready',
      },
    ]);
    cleanup(fixture);
  });

  it('records distinct connector health details with the same status timestamp', () => {
    const fixture = makeFixture();
    const health = {
      connectorId: 'tiktok',
      status: 'failed' as const,
      since: '2026-01-01T00:00:00.000Z',
    };
    fixture.store.recordConnectorHealthTransition({
      ...health,
      message: 'connect failed',
      details: { attempt: 1 },
    });
    fixture.store.recordConnectorHealthTransition({
      ...health,
      message: 'retry scheduled',
      details: { attempt: 2 },
    });

    const events = fixture.store.listConnectorStatusEvents(10);
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.message)).toEqual(['connect failed', 'retry scheduled']);
    cleanup(fixture);
  });
});

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'sie-runtime-'));
  return openFixture(dir);
}

function openFixture(dir: string) {
  const db = new BetterSqliteClient(join(dir, 'engine.sqlite'));
  applyMigrations(db, getCoreMigrations(), getLogger());
  const store = new SqliteRuntimeStateStore(db);
  return { dir, db, store };
}

function cleanup(fixture: { dir: string; db: BetterSqliteClient }) {
  fixture.db.close();
  cleanupFixture(fixture.dir);
}

function cleanupFixture(dir: string) {
  rmSync(dir, { recursive: true, force: true });
}
