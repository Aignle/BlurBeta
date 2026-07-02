import type { DbClient, Migration, Logger } from '@sie/core';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Reads the core init SQL bundled with the @sie/db package.
 * Module-specific migrations are passed in by each module.
 */
export function getCoreMigrations(): Migration[] {
  const initSql = readFileSync(
    resolve(__dirname, '../src/migrations/001_init.sql'),
    'utf8'
  );
  const runtimeSql = readFileSync(
    resolve(__dirname, '../src/migrations/002_runtime_state.sql'),
    'utf8'
  );
  return [
    { id: 'core_001_init', sql: initSql },
    { id: 'core_002_runtime_state', sql: runtimeSql },
  ];
}

/**
 * Apply migrations idempotently. Each migration's id is recorded in
 * `schema_migrations`; previously-applied ids are skipped.
 */
export function applyMigrations(
  db: DbClient,
  migrations: readonly Migration[],
  logger: Logger
): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
    );
  `);
  const has = db.prepare<[string], { id: string }>(
    'SELECT id FROM schema_migrations WHERE id = ?'
  );
  const insert = db.prepare<[string]>(
    'INSERT INTO schema_migrations (id) VALUES (?)'
  );

  for (const m of migrations) {
    if (has.get(m.id)) {
      logger.debug({ id: m.id }, 'migration already applied');
      continue;
    }
    logger.info({ id: m.id }, 'applying migration');
    db.transaction(() => {
      db.exec(m.sql);
      insert.run(m.id);
    });
  }
}
