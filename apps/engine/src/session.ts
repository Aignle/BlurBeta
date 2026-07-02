/**
 * Stream session lifecycle + first-message-of-session detection.
 *
 * For MVP, sessions are started/ended manually via `!stream start|end` or the
 * dashboard. Auto-detect can be added later by listening for OBS or Twitch
 * stream-online events.
 */

import type { DbClient, EventBus, Logger } from '@sie/core';
import { writeEventLog } from '@sie/core';

export class SessionManager {
  /** In-memory cache of the active session id, refreshed at startup. */
  private activeSessionId: number | null = null;

  /** Seen this session: userIds that already had their firstMessage event fired. */
  private seenThisSession = new Set<number>();

  constructor(
    private readonly db: DbClient,
    private readonly events: EventBus,
    private readonly logger: Logger
  ) {
    this.refreshActive();
  }

  current(): number | null {
    return this.activeSessionId;
  }

  refreshActive(): void {
    const row = this.db
      .prepare<[], { id: number }>(
        'SELECT id FROM stream_sessions WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1'
      )
      .get();
    this.activeSessionId = row ? row.id : null;
    this.seenThisSession.clear();
    if (this.activeSessionId) {
      // Re-seed with users who have already chatted in this session.
      const seen = this.db
        .prepare<[number], { user_id: number }>(
          `SELECT DISTINCT actor_user_id AS user_id FROM event_logs
           WHERE module = 'engine' AND event = 'chat.firstMessage' AND ts > (
             SELECT started_at FROM stream_sessions WHERE id = ?
           )`
        )
        .all(this.activeSessionId);
      for (const r of seen) this.seenThisSession.add(r.user_id);
    }
  }

  start(): { id: number } {
    if (this.activeSessionId != null) {
      this.logger.warn({ sid: this.activeSessionId }, 'session already active');
      return { id: this.activeSessionId };
    }
    const now = Math.floor(Date.now() / 1000);
    const res = this.db
      .prepare<[number]>('INSERT INTO stream_sessions (started_at) VALUES (?)')
      .run(now);
    const id = Number(res.lastInsertRowid);
    this.activeSessionId = id;
    this.seenThisSession.clear();
    writeEventLog(this.db, {
      level: 'info',
      module: 'engine',
      event: 'session.started',
      data: { sessionId: id, startedAt: now },
    });
    void this.events.emit('session.started', { sessionId: id, startedAt: now });
    this.logger.info({ sid: id }, 'session started');
    return { id };
  }

  end(): { id: number } | null {
    if (this.activeSessionId == null) return null;
    const id = this.activeSessionId;
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare<[number, number]>('UPDATE stream_sessions SET ended_at = ? WHERE id = ?')
      .run(now, id);
    this.activeSessionId = null;
    this.seenThisSession.clear();
    writeEventLog(this.db, {
      level: 'info',
      module: 'engine',
      event: 'session.ended',
      data: { sessionId: id, endedAt: now },
    });
    void this.events.emit('session.ended', { sessionId: id, endedAt: now });
    this.logger.info({ sid: id }, 'session ended');
    return { id };
  }

  /**
   * Call from the chat adapter for every message. Emits 'user.firstMessage'
   * the first time we see a user in the active session.
   */
  noteMessage(userId: number, login: string): void {
    if (this.activeSessionId == null) return;
    if (this.seenThisSession.has(userId)) return;
    this.seenThisSession.add(userId);
    writeEventLog(this.db, {
      level: 'debug',
      module: 'engine',
      event: 'chat.firstMessage',
      data: { login },
      actorUserId: userId,
    });
    void this.events.emit('user.firstMessage', {
      sessionId: this.activeSessionId,
      userId,
      login,
    });
  }
}
