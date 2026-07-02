/**
 * Stream session lifecycle. Manual start/end for MVP — exposed as both
 * !stream start / !stream end and as POST /api/session/start|end.
 */

import type { DbClient, EventBus, Logger } from '@sie/core';

export class SessionStore {
  private cachedActiveId: number | null | undefined = undefined;

  constructor(
    private readonly db: DbClient,
    private readonly events: EventBus,
    private readonly logger: Logger
  ) {}

  current(): number | null {
    if (this.cachedActiveId !== undefined) return this.cachedActiveId;
    const row = this.db
      .prepare<[], { id: number }>(
        'SELECT id FROM stream_sessions WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1'
      )
      .get();
    this.cachedActiveId = row?.id ?? null;
    return this.cachedActiveId;
  }

  async start(): Promise<{ id: number }> {
    if (this.current() != null) {
      throw new Error('A session is already active.');
    }
    const now = Math.floor(Date.now() / 1000);
    const res = this.db
      .prepare<[number]>('INSERT INTO stream_sessions (started_at) VALUES (?)')
      .run(now);
    const id = Number(res.lastInsertRowid);
    this.cachedActiveId = id;
    this.logger.info({ id }, 'stream session started');
    await this.events.emit('session.started', { sessionId: id, startedAt: now });
    return { id };
  }

  async end(): Promise<{ id: number } | null> {
    const id = this.current();
    if (id == null) return null;
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare<[number, number]>('UPDATE stream_sessions SET ended_at = ? WHERE id = ?')
      .run(now, id);
    this.cachedActiveId = null;
    this.logger.info({ id }, 'stream session ended');
    await this.events.emit('session.ended', { sessionId: id, endedAt: now });
    return { id };
  }

  // First-message tracking lives here as it's session-scoped.
  hasSpoken(userId: number, sessionId: number): boolean {
    const row = this.db
      .prepare<[number, string], { id: number }>(
        `SELECT id FROM event_logs
         WHERE module = 'engine' AND event = 'first_message'
           AND actor_user_id = ? AND data_json LIKE ?`
      )
      .get(userId, `%"sessionId":${sessionId}%`);
    return !!row;
  }

  markSpoken(userId: number, sessionId: number): void {
    this.db
      .prepare<[string, number]>(
        `INSERT INTO event_logs (level, module, event, data_json, actor_user_id)
         VALUES ('info', 'engine', 'first_message', ?, ?)`
      )
      .run(JSON.stringify({ sessionId }), userId);
  }
}
