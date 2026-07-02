import type { DbClient, SettingsStore } from '@sie/core';

/**
 * Module settings persisted as JSON. Read/written through the SettingsStore
 * interface so modules don't know about SQL.
 */
export class SqliteSettingsStore implements SettingsStore {
  constructor(private readonly db: DbClient) {}

  get<T = unknown>(module: string, key: string, fallback: T): T {
    const row = this.db
      .prepare<[string, string], { value_json: string }>(
        'SELECT value_json FROM module_settings WHERE module = ? AND key = ?'
      )
      .get(module, key);
    if (!row) return fallback;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return fallback;
    }
  }

  set(module: string, key: string, value: unknown): void {
    this.db
      .prepare<[string, string, string]>(
        `INSERT INTO module_settings (module, key, value_json)
         VALUES (?, ?, ?)
         ON CONFLICT(module, key) DO UPDATE SET value_json = excluded.value_json`
      )
      .run(module, key, JSON.stringify(value));
  }
}
