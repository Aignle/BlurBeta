import Database, { type Database as DB } from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DbClient } from '@sie/core';

/**
 * Wrapper around better-sqlite3 implementing the DbClient interface from core.
 * Synchronous on purpose — better-sqlite3 is fast and removes async footguns.
 */
export class BetterSqliteClient implements DbClient {
  private readonly db: DB;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('synchronous = NORMAL');
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  prepare<TParams extends unknown[] = unknown[], TRow = unknown>(sql: string) {
    const stmt = this.db.prepare(sql);
    return {
      run: (...params: TParams) => stmt.run(...(params as unknown[])) as { changes: number; lastInsertRowid: number | bigint },
      get: (...params: TParams) => stmt.get(...(params as unknown[])) as TRow | undefined,
      all: (...params: TParams) => stmt.all(...(params as unknown[])) as TRow[],
    };
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  close(): void {
    this.db.close();
  }

  /** Internal handle for migration runner. Don't use from modules. */
  raw(): DB {
    return this.db;
  }
}
