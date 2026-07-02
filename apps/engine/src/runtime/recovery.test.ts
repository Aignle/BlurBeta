import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getLogger, type EffectDispatcher } from '@sie/core';
import { BetterSqliteClient, SqliteRuntimeStateStore, applyMigrations, getCoreMigrations } from '@sie/db';
import { type EffectExecutionResult, type EffectIntent, type EngineEvent } from '@sie/shared';
import { runPanicReset, runStartupRecovery } from './recovery.js';

describe('runStartupRecovery', () => {
  it('expires active curses, marks stale effects, and dispatches configured safe resets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sie-recovery-'));
    const db = new BetterSqliteClient(join(dir, 'engine.sqlite'));
    applyMigrations(db, getCoreMigrations(), getLogger());
    const store = new SqliteRuntimeStateStore(db);
    store.saveActiveCurse({
      id: 'curse-1',
      curseType: 'fog',
      status: 'active',
      updatedAt: new Date().toISOString(),
    });
    store.saveActiveEffect({
      id: 'effect-1',
      effectKind: 'audio.play',
      status: 'started',
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const dispatched: EffectIntent[] = [];
    const recovery = await runStartupRecovery({
      runtime: store,
      effects: {
        dispatch: async (intent): Promise<EffectExecutionResult> => {
          dispatched.push(intent);
          return {
            effectId: `reset-${intent.target}`,
            status: 'completed',
            connectorId: intent.target,
          };
        },
      } satisfies EffectDispatcher,
      emitEvent: (_event: EngineEvent) => {},
      logger: getLogger(),
      includeSerialStartupReset: true,
    });

    expect(recovery.expiredActiveCurses).toBe(1);
    expect(recovery.markedStaleEffects).toBe(1);
    expect(dispatched.map((intent) => intent.kind)).toEqual([
      'overlay.clear',
      'obs.reset',
      'audio.stop',
      'serial.reset',
    ]);
    expect(store.listActiveCurses()).toHaveLength(0);
    expect(store.listActiveEffects()).toHaveLength(0);

    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('skips startup serial reset when it is not configured', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sie-recovery-no-serial-'));
    const db = new BetterSqliteClient(join(dir, 'engine.sqlite'));
    applyMigrations(db, getCoreMigrations(), getLogger());
    const store = new SqliteRuntimeStateStore(db);

    const dispatched: EffectIntent[] = [];
    await runStartupRecovery({
      runtime: store,
      effects: {
        dispatch: async (intent): Promise<EffectExecutionResult> => {
          dispatched.push(intent);
          return {
            effectId: `reset-${intent.target}`,
            status: 'completed',
            connectorId: intent.target,
          };
        },
      } satisfies EffectDispatcher,
      emitEvent: (_event: EngineEvent) => {},
      logger: getLogger(),
      includeSerialStartupReset: false,
    });

    expect(dispatched.map((intent) => intent.kind)).toEqual([
      'overlay.clear',
      'obs.reset',
      'audio.stop',
    ]);

    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('runPanicReset', () => {
  it('dispatches overlay.clear as part of panic reset', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sie-panic-reset-'));
    const db = new BetterSqliteClient(join(dir, 'engine.sqlite'));
    applyMigrations(db, getCoreMigrations(), getLogger());
    const store = new SqliteRuntimeStateStore(db);
    store.saveActiveCurse({
      id: 'curse-1',
      curseType: 'fog',
      status: 'active',
      updatedAt: new Date().toISOString(),
    });

    const dispatched: EffectIntent[] = [];
    const result = await runPanicReset({
      runtime: store,
      effects: {
        dispatch: async (intent): Promise<EffectExecutionResult> => {
          dispatched.push(intent);
          return {
            effectId: `reset-${intent.target}`,
            status: 'completed',
            connectorId: intent.target,
          };
        },
      } satisfies EffectDispatcher,
      emitEvent: (_event: EngineEvent) => {},
      logger: getLogger(),
    });

    expect(result.expiredActiveCurses).toBe(1);
    expect(result.correlationId).toBeTruthy();
    expect(dispatched.map((intent) => intent.kind)).toEqual([
      'overlay.clear',
      'obs.reset',
      'audio.stop',
      'serial.reset',
    ]);
    expect(result.resetResults.map((item) => item.kind)).toEqual([
      'overlay.clear',
      'obs.reset',
      'audio.stop',
      'serial.reset',
    ]);
    expect(result.failures).toEqual([]);

    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
