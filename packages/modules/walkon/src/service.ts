/**
 * Walk-on business logic. Pure-ish: takes a DbClient + ctx and exposes
 * operations called by both chat commands and HTTP routes.
 *
 * Never touches transport clients directly. It emits typed effect intents through
 * the engine effect router and uses shared context services like Discord as needed.
 */

import { randomUUID } from 'node:crypto';
import type { ModuleContext } from '@sie/core';
import {
  eventSource,
  isSafeAudioFilename,
  isValidUrl,
  parseTimestampRange,
  clipDurationOk,
  normalizeUsername,
  isValidUsername,
  type WalkonNomination,
  type NominationStatus,
} from '@sie/shared';
import { assertTransition } from './state-machine.js';
import { postQueuedToDiscord } from './discord-notifier.js';

export interface WalkonSettings {
  voteThreshold: number;        // yes votes needed to enter queued
  positiveRatio: number;        // yes / (yes + no) min
  clipMinSeconds: number;
  clipMaxSeconds: number;
  cooldownGlobalSeconds: number;
  cooldownPerUserSeconds: number;
}

export const DEFAULT_SETTINGS: WalkonSettings = {
  voteThreshold: 10,
  positiveRatio: 0.6,
  clipMinSeconds: 5,
  clipMaxSeconds: 12,
  cooldownGlobalSeconds: 30,
  cooldownPerUserSeconds: 600,
};

const MOD = 'walkon';

export class WalkonService {
  constructor(private readonly ctx: ModuleContext) {}

  // -------- settings --------

  settings(): WalkonSettings {
    return this.ctx.settings.get<WalkonSettings>(MOD, 'config', DEFAULT_SETTINGS);
  }

  // -------- users --------

  /** Find or create a user row from a chat message. Returns user id. */
  upsertUser(opts: {
    twitchUserId?: string;
    login: string;
    displayName?: string;
    isSubscriber?: boolean;
  }): number {
    const login = normalizeUsername(opts.login);
    if (!isValidUsername(login)) {
      throw new Error(`Invalid username: ${opts.login}`);
    }
    const now = Math.floor(Date.now() / 1000);
    const existing = this.ctx.db
      .prepare<[string], { id: number }>(
        'SELECT id FROM users WHERE twitch_login = ?'
      )
      .get(login);
    if (existing) {
      this.ctx.db
        .prepare<[number, string | null, number, string]>(
          `UPDATE users SET
             last_seen_at = ?,
             display_name = COALESCE(?, display_name),
             is_subscriber = MAX(is_subscriber, ?)
           WHERE twitch_login = ?`
        )
        .run(now, opts.displayName ?? null, opts.isSubscriber ? 1 : 0, login);
      return existing.id;
    }
    const res = this.ctx.db
      .prepare<[string | null, string, string | null, number, number]>(
        `INSERT INTO users (twitch_user_id, twitch_login, display_name, is_subscriber, last_seen_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        opts.twitchUserId ?? null,
        login,
        opts.displayName ?? null,
        opts.isSubscriber ? 1 : 0,
        now
      );
    return Number(res.lastInsertRowid);
  }

  getUserByLogin(login: string): { id: number; isSubscriber: boolean } | null {
    const row = this.ctx.db
      .prepare<[string], { id: number; is_subscriber: number }>(
        'SELECT id, is_subscriber FROM users WHERE twitch_login = ?'
      )
      .get(normalizeUsername(login));
    return row ? { id: row.id, isSubscriber: row.is_subscriber === 1 } : null;
  }

  // -------- nominate --------

  /**
   * Create a nomination. Throws Error with a chat-friendly message on validation
   * failure; chat handlers turn the throw into a reply.
   */
  nominate(input: {
    nominator: { userId: number; isSubscriber: boolean };
    targetLogin: string;
    songTitle: string;
    artist?: string;
    link: string;
    timestampRange: string;       // raw "0:43-0:53"
    reason?: string;
  }): { id: number } {
    if (!input.nominator.isSubscriber) {
      throw new Error('Only subscribers can nominate.');
    }
    const targetLogin = normalizeUsername(input.targetLogin);
    if (!isValidUsername(targetLogin)) throw new Error('Invalid target username.');
    if (input.songTitle.trim().length === 0 || input.songTitle.length > 200)
      throw new Error('Song title required.');
    if (!isValidUrl(input.link)) throw new Error('Link must be a valid http(s) URL.');

    const ts = parseTimestampRange(input.timestampRange);
    if (!ts) throw new Error('Timestamp must look like 0:43-0:53.');
    const cfg = this.settings();
    if (!clipDurationOk(ts.startSeconds, ts.endSeconds, cfg.clipMinSeconds, cfg.clipMaxSeconds)) {
      throw new Error(
        `Clip must be ${cfg.clipMinSeconds}-${cfg.clipMaxSeconds} seconds.`
      );
    }

    // Target must exist as a user. (Subscribers are checked at play time too.)
    const target = this.getUserByLogin(targetLogin);
    if (!target) {
      // Create a row for them; we'll mark subscriber=false. They can still receive a nomination,
      // and when they later chat we'll update is_subscriber from their badges.
      const now = Math.floor(Date.now() / 1000);
      const res = this.ctx.db
        .prepare<[string, number]>(
          'INSERT INTO users (twitch_login, last_seen_at) VALUES (?, ?)'
        )
        .run(targetLogin, now);
      input = { ...input };
      const targetId = Number(res.lastInsertRowid);
      return this.insertNomination(targetId, input);
    }
    return this.insertNomination(target.id, input);
  }

  private insertNomination(
    targetUserId: number,
    input: {
      nominator: { userId: number };
      songTitle: string;
      artist?: string;
      link: string;
      timestampRange: string;
      reason?: string;
    }
  ): { id: number } {
    const ts = parseTimestampRange(input.timestampRange)!;
    const res = this.ctx.db
      .prepare<[number, number, string, string | null, string, number, number, string | null]>(
        `INSERT INTO walkon_nominations
            (target_user_id, nominator_user_id, song_title, artist, link,
             clip_start_seconds, clip_end_seconds, reason, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'voting')`
      )
      .run(
        targetUserId,
        input.nominator.userId,
        input.songTitle.trim(),
        input.artist?.trim() || null,
        input.link.trim(),
        ts.startSeconds,
        ts.endSeconds,
        input.reason?.trim() || null
      );
    const id = Number(res.lastInsertRowid);
    this.logEvent('info', 'nomination.created', { id, targetUserId }, input.nominator.userId);
    return { id };
  }

  // -------- vote --------

  /**
   * Cast or update a vote. Returns the up-to-date counts and the
   * resulting status (in case the threshold was just crossed).
   */
  vote(input: {
    voter: { userId: number; isSubscriber: boolean };
    targetLogin: string;
    yes: boolean;
  }): { nominationId: number; status: NominationStatus; yes: number; no: number } {
    if (!input.voter.isSubscriber) {
      throw new Error('Only subscribers can vote.');
    }
    const target = this.getUserByLogin(input.targetLogin);
    if (!target) throw new Error('No such user.');

    // Vote on the most recent 'voting' nomination for that target.
    const nom = this.ctx.db
      .prepare<[number], { id: number; status: NominationStatus }>(
        `SELECT id, status FROM walkon_nominations
         WHERE target_user_id = ? AND status = 'voting'
         ORDER BY id DESC LIMIT 1`
      )
      .get(target.id);
    if (!nom) throw new Error('No active nomination for that user.');
    if (nom.id === input.voter.userId) {
      // tiny safeguard; voter_user_id and nomination_id are different fields, just sanity
    }

    this.ctx.db.transaction(() => {
      this.ctx.db
        .prepare<[number, number, number]>(
          `INSERT INTO walkon_votes (nomination_id, voter_user_id, vote)
           VALUES (?, ?, ?)
           ON CONFLICT (nomination_id, voter_user_id)
           DO UPDATE SET vote = excluded.vote, created_at = strftime('%s','now')`
        )
        .run(nom.id, input.voter.userId, input.yes ? 1 : -1);
      this.recountVotes(nom.id);
    });

    const updated = this.getNomination(nom.id);
    if (!updated) throw new Error('Nomination disappeared.');

    let status: NominationStatus = updated.status;
    const cfg = this.settings();
    if (
      status === 'voting' &&
      updated.yesVotes >= cfg.voteThreshold &&
      updated.yesVotes / Math.max(1, updated.yesVotes + updated.noVotes) >= cfg.positiveRatio
    ) {
      status = this.transitionTo(nom.id, 'queued');
      // fire-and-forget Discord ping
      void postQueuedToDiscord(this.ctx, updated).catch((err) =>
        this.ctx.logger.warn({ err }, 'discord webhook failed')
      );
    }

    return { nominationId: nom.id, status, yes: updated.yesVotes, no: updated.noVotes };
  }

  private recountVotes(nominationId: number): void {
    this.ctx.db
      .prepare<[number]>(
        `UPDATE walkon_nominations
         SET yes_votes = (SELECT COUNT(*) FROM walkon_votes WHERE nomination_id = walkon_nominations.id AND vote = 1),
             no_votes  = (SELECT COUNT(*) FROM walkon_votes WHERE nomination_id = walkon_nominations.id AND vote = -1),
             updated_at = strftime('%s','now')
         WHERE id = ?`
      )
      .run(nominationId);
  }

  // -------- mod actions --------

  markReady(input: {
    actorUserId: number;
    nominationId: number;
    filename: string;
  }): void {
    if (!isSafeAudioFilename(input.filename)) {
      throw new Error('Filename failed safety check.');
    }
    const nom = this.requireNomination(input.nominationId);
    this.ctx.db.transaction(() => {
      this.transitionTo(nom.id, 'ready');
      // Supersede any previous ready song for this target.
      const prev = this.ctx.db
        .prepare<[number], { nomination_id: number }>(
          'SELECT nomination_id FROM walkon_songs WHERE target_user_id = ?'
        )
        .get(nom.targetUserId);
      if (prev && prev.nomination_id !== nom.id) {
        this.transitionTo(prev.nomination_id, 'superseded');
      }
      this.ctx.db
        .prepare<[number, number, string]>(
          `INSERT INTO walkon_songs (target_user_id, nomination_id, audio_filename, enabled)
           VALUES (?, ?, ?, 1)
           ON CONFLICT (target_user_id) DO UPDATE SET
             nomination_id = excluded.nomination_id,
             audio_filename = excluded.audio_filename,
             enabled = 1,
             updated_at = strftime('%s','now')`
        )
        .run(nom.targetUserId, nom.id, input.filename);
      this.ctx.db
        .prepare<[string, number]>(
          'UPDATE walkon_nominations SET audio_filename = ?, updated_at = strftime(\'%s\',\'now\') WHERE id = ?'
        )
        .run(input.filename, nom.id);
    });
    this.logEvent('info', 'nomination.ready', { id: nom.id, filename: input.filename }, input.actorUserId);
  }

  reject(input: { actorUserId: number; nominationId: number; reason: string }): void {
    const nom = this.requireNomination(input.nominationId);
    this.ctx.db.transaction(() => {
      this.transitionTo(nom.id, 'rejected');
      this.ctx.db
        .prepare<[string, number]>(
          'UPDATE walkon_nominations SET rejected_reason = ?, updated_at = strftime(\'%s\',\'now\') WHERE id = ?'
        )
        .run(input.reason.slice(0, 500), nom.id);
    });
    this.logEvent('info', 'nomination.rejected', { id: nom.id, reason: input.reason }, input.actorUserId);
  }

  changeTimestamp(input: {
    actorUserId: number;
    nominationId: number;
    range: string;
  }): void {
    const ts = parseTimestampRange(input.range);
    if (!ts) throw new Error('Invalid timestamp.');
    const cfg = this.settings();
    if (!clipDurationOk(ts.startSeconds, ts.endSeconds, cfg.clipMinSeconds, cfg.clipMaxSeconds)) {
      throw new Error(`Clip must be ${cfg.clipMinSeconds}-${cfg.clipMaxSeconds}s.`);
    }
    this.requireNomination(input.nominationId);
    this.ctx.db
      .prepare<[number, number, number]>(
        'UPDATE walkon_nominations SET clip_start_seconds = ?, clip_end_seconds = ?, updated_at = strftime(\'%s\',\'now\') WHERE id = ?'
      )
      .run(ts.startSeconds, ts.endSeconds, input.nominationId);
    this.logEvent('info', 'nomination.retimed', { id: input.nominationId, ts }, input.actorUserId);
  }

  disableSong(input: { actorUserId: number; targetUserId: number }): void {
    this.ctx.db
      .prepare<[number]>('UPDATE walkon_songs SET enabled = 0, updated_at = strftime(\'%s\',\'now\') WHERE target_user_id = ?')
      .run(input.targetUserId);
    this.logEvent('info', 'song.disabled', { targetUserId: input.targetUserId }, input.actorUserId);
  }

  resetPlayed(input: { actorUserId: number; targetUserId: number }): void {
    const sid = this.ctx.currentSessionId();
    if (sid == null) return;
    this.ctx.db
      .prepare<[number, number]>('DELETE FROM walkon_played WHERE session_id = ? AND target_user_id = ?')
      .run(sid, input.targetUserId);
    this.logEvent('info', 'played.reset', { targetUserId: input.targetUserId }, input.actorUserId);
  }

  /** Test play - bypasses the played-once-per-session guard. */
  async testPlay(targetUserId: number): Promise<{ ok: boolean; message?: string }> {
    const song = this.getReadySong(targetUserId);
    if (!song) return { ok: false, message: 'No ready song for that user.' };
    const res = await this.ctx.effects.dispatch(
      {
        kind: 'audio.play',
        target: 'agent',
        payload: {
          filename: song.audioFilename,
          mode: 'test',
        },
      },
      {
        source: eventSource('module', 'walkon.test'),
        moduleId: MOD,
        sessionId: this.ctx.currentSessionId(),
        correlationId: randomUUID(),
      }
    );
    return {
      ok: res.status !== 'failed' && res.status !== 'skipped' && res.status !== 'timed_out',
      message: res.message,
    };
  }

  // -------- play (called from event handler on first message) --------

  /**
   * Play the user's walk-on if eligible. Returns true if a play attempt was made.
   * Idempotent at the DB level via UNIQUE(session_id, target_user_id).
   */
  async playForUserIfEligible(userId: number): Promise<boolean> {
    const sid = this.ctx.currentSessionId();
    if (sid == null) return false;
    if (this.isCooldownActive('walkon:global')) return false;
    if (this.isCooldownActive(`walkon:user:${userId}`)) return false;

    const already = this.ctx.db
      .prepare<[number, number], { id: number }>(
        'SELECT id FROM walkon_played WHERE session_id = ? AND target_user_id = ?'
      )
      .get(sid, userId);
    if (already) return false;

    const u = this.ctx.db
      .prepare<[number], { is_subscriber: number }>(
        'SELECT is_subscriber FROM users WHERE id = ?'
      )
      .get(userId);
    if (!u || u.is_subscriber !== 1) return false;

    const song = this.getReadySong(userId);
    if (!song || !song.enabled) return false;

    try {
      this.ctx.db
        .prepare<[number, number, number]>(
          'INSERT INTO walkon_played (session_id, target_user_id, nomination_id) VALUES (?, ?, ?)'
        )
        .run(sid, userId, song.nominationId);
    } catch {
      return false;
    }

    const res = await this.ctx.effects.dispatch(
      {
        kind: 'audio.play',
        target: 'agent',
        payload: {
          filename: song.audioFilename,
          mode: 'normal',
        },
      },
      {
        source: eventSource('module', 'walkon.auto'),
        moduleId: MOD,
        actorUserId: userId,
        sessionId: sid,
        correlationId: randomUUID(),
      }
    );
    const details = res.details ?? {};
    if (res.status === 'failed' || res.status === 'skipped' || res.status === 'timed_out') {
      this.logEvent('error', 'play.failed', {
        userId,
        filename: song.audioFilename,
        effectId: res.effectId,
        status: res.status,
        message: res.message,
        retried: details.retried ?? false,
        attempts: details.attempts ?? 1,
      });
      this.ctx.db
        .prepare<[number, number]>('DELETE FROM walkon_played WHERE session_id = ? AND target_user_id = ?')
        .run(sid, userId);
      return true;
    }
    this.applyCooldownsForPlay(userId);
    if (res.status === 'accepted') {
      this.logEvent('info', 'play.queued', {
        userId,
        filename: song.audioFilename,
        effectId: res.effectId,
        retried: details.retried ?? false,
        attempts: details.attempts ?? 1,
      });
    } else {
      this.logEvent('info', 'play.started', {
        userId,
        filename: song.audioFilename,
        effectId: res.effectId,
        retried: details.retried ?? false,
        attempts: details.attempts ?? 1,
      });
    }
    return true;
  }

  // -------- queries --------

  getNomination(id: number): WalkonNomination | null {
    const row = this.ctx.db
      .prepare<[number], NominationRow>(
        `SELECT * FROM walkon_nominations WHERE id = ?`
      )
      .get(id);
    return row ? rowToNomination(row) : null;
  }

  listByStatus(status: NominationStatus, limit = 50): WalkonNomination[] {
    return this.ctx.db
      .prepare<[NominationStatus, number], NominationRow>(
        'SELECT * FROM walkon_nominations WHERE status = ? ORDER BY id DESC LIMIT ?'
      )
      .all(status, limit)
      .map(rowToNomination);
  }

  getReadySong(targetUserId: number): {
    targetUserId: number;
    nominationId: number;
    audioFilename: string;
    enabled: boolean;
  } | null {
    const r = this.ctx.db
      .prepare<[number], { target_user_id: number; nomination_id: number; audio_filename: string; enabled: number }>(
        'SELECT * FROM walkon_songs WHERE target_user_id = ?'
      )
      .get(targetUserId);
    return r
      ? {
          targetUserId: r.target_user_id,
          nominationId: r.nomination_id,
          audioFilename: r.audio_filename,
          enabled: r.enabled === 1,
        }
      : null;
  }

  // -------- helpers --------

  private requireNomination(id: number): WalkonNomination {
    const n = this.getNomination(id);
    if (!n) throw new Error(`Nomination ${id} not found.`);
    return n;
  }

  private transitionTo(id: number, to: NominationStatus): NominationStatus {
    const cur = this.ctx.db
      .prepare<[number], { status: NominationStatus }>(
        'SELECT status FROM walkon_nominations WHERE id = ?'
      )
      .get(id);
    if (!cur) throw new Error(`Nomination ${id} not found.`);
    assertTransition(cur.status, to);
    this.ctx.db
      .prepare<[NominationStatus, number]>(
        'UPDATE walkon_nominations SET status = ?, updated_at = strftime(\'%s\',\'now\') WHERE id = ?'
      )
      .run(to, id);
    return to;
  }

  private logEvent(
    level: 'info' | 'warn' | 'error' | 'debug',
    event: string,
    data?: Record<string, unknown>,
    actorUserId?: number
  ): void {
    this.ctx.db
      .prepare<[string, string, string, string | null, number | null]>(
        'INSERT INTO event_logs (level, module, event, data_json, actor_user_id) VALUES (?, ?, ?, ?, ?)'
      )
      .run(level, MOD, event, data ? JSON.stringify(data) : null, actorUserId ?? null);
  }

  private isCooldownActive(key: string): boolean {
    const record = this.ctx.runtime.getCooldown(key);
    if (!record) return false;
    return record.expiresAt > new Date().toISOString();
  }

  private applyCooldownsForPlay(userId: number): void {
    const cfg = this.settings();
    const now = Date.now();
    if (cfg.cooldownGlobalSeconds > 0) {
      this.ctx.runtime.upsertCooldown({
        key: 'walkon:global',
        scope: MOD,
        expiresAt: new Date(now + cfg.cooldownGlobalSeconds * 1000).toISOString(),
        reason: 'walkon global playback cooldown',
      });
    }
    if (cfg.cooldownPerUserSeconds > 0) {
      this.ctx.runtime.upsertCooldown({
        key: `walkon:user:${userId}`,
        scope: MOD,
        expiresAt: new Date(now + cfg.cooldownPerUserSeconds * 1000).toISOString(),
        reason: 'walkon per-user playback cooldown',
      });
    }
  }
}

interface NominationRow {
  id: number;
  target_user_id: number;
  nominator_user_id: number;
  song_title: string;
  artist: string | null;
  link: string;
  clip_start_seconds: number;
  clip_end_seconds: number;
  reason: string | null;
  status: NominationStatus;
  yes_votes: number;
  no_votes: number;
  rejected_reason: string | null;
  audio_filename: string | null;
  created_at: number;
  updated_at: number;
}

function rowToNomination(r: NominationRow): WalkonNomination {
  return {
    id: r.id,
    targetUserId: r.target_user_id,
    nominatorUserId: r.nominator_user_id,
    songTitle: r.song_title,
    artist: r.artist,
    link: r.link,
    clipStartSeconds: r.clip_start_seconds,
    clipEndSeconds: r.clip_end_seconds,
    reason: r.reason,
    status: r.status,
    yesVotes: r.yes_votes,
    noVotes: r.no_votes,
    rejectedReason: r.rejected_reason,
    audioFilename: r.audio_filename,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}


