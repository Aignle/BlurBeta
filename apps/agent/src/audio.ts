/**
 * Audio playback for the Gaming PC. Spawns the configured audio command
 * (ffplay by default) with a single argument: the absolute path to a file
 * inside WALKON_AUDIO_DIR.
 *
 * Security:
 *  - The filename comes from the engine over the LAN. We treat it as untrusted.
 *  - We pre-validate with isSafeAudioFilename, then realpath-resolve and check
 *    that the resolved path is inside the configured folder. No shell, no
 *    string concat into a command string - we use spawn with an array of args.
 */

import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { resolve as pathResolve, sep } from 'node:path';
import type {
  EngineEventSource,
  PlaybackAck,
  PlaybackTelemetryMeta,
  QueuedPlaybackAck,
  StartedPlaybackAck,
} from '@sie/shared';
import { isSafeAudioFilename } from '@sie/shared';
import type { Logger } from '@sie/core';

type CooldownPolicy = 'respect' | 'ignore';

interface PlaybackJob {
  id: string;
  kind: 'normal' | 'test';
  filename: string;
  absPath: string;
  requestedAt: number;
  cooldownPolicy: CooldownPolicy;
  telemetry: PlaybackTelemetryMeta;
}

interface CurrentPlayback {
  id: string;
  job: PlaybackJob;
  process: ChildProcess;
  startedAt: number;
}

interface PlaybackHooks {
  onCompleted?: (evt: {
    playbackId: string;
    source: EngineEventSource;
    filename: string;
    completedAt: number;
    correlationId: string;
    causationId?: string;
    moduleId?: string;
    actorUserId?: number | null;
    sessionId?: number | null;
  }) => void | Promise<void>;
}

export class AudioPlayer {
  private currentPlayback: CurrentPlayback | null = null;
  private lastStartedAt: number | null = null;
  private volume = 0.8;
  private queue: PlaybackJob[] = [];
  private queueTimer: NodeJS.Timeout | null = null;
  private suppressDrainForPlaybackIds = new Set<string>();
  private draining = false;

  constructor(
    private readonly cfg: { audioDir: string; audioCmd: string; cooldownSeconds: number },
    private readonly logger: Logger,
    private readonly hooks?: PlaybackHooks
  ) {}

  isPlaying(): boolean {
    return this.currentPlayback !== null;
  }

  status(): {
    playing: boolean;
    currentFile: string | null;
    startedAt: number | null;
    volume: number;
    queueLength: number;
    cooldownRemainingSeconds: number;
  } {
    return {
      playing: this.isPlaying(),
      currentFile: this.currentPlayback?.job.filename ?? null,
      startedAt: this.currentPlayback?.startedAt ?? null,
      volume: this.volume,
      queueLength: this.queue.length,
      cooldownRemainingSeconds: this.cooldownRemaining(false),
    };
  }

  setVolume(v: number): void {
    if (v < 0 || v > 1 || !Number.isFinite(v)) {
      throw new Error('volume must be 0..1');
    }
    this.volume = v;
  }

  async stop(): Promise<boolean> {
    const res = await this.stopCurrent({
      reason: 'manual_stop',
      advanceQueue: true,
    });
    return res.stopped;
  }

  async resolveFile(filename: string): Promise<string> {
    if (!isSafeAudioFilename(filename)) {
      const err = new Error('invalid_filename');
      (err as Error & { code: string }).code = 'invalid_filename';
      throw err;
    }
    const absDir = await realpath(this.cfg.audioDir);
    const candidate = pathResolve(absDir, filename);
    let real: string;
    try {
      real = await realpath(candidate);
    } catch {
      const err = new Error('file_missing');
      (err as Error & { code: string }).code = 'file_missing';
      throw err;
    }
    if (!(real === absDir || real.startsWith(absDir + sep))) {
      const err = new Error('invalid_filename');
      (err as Error & { code: string }).code = 'invalid_filename';
      throw err;
    }
    const s = await stat(real);
    if (!s.isFile()) {
      const err = new Error('file_missing');
      (err as Error & { code: string }).code = 'file_missing';
      throw err;
    }
    return real;
  }

  async play(
    filename: string,
    opts?: {
      allowOverlap?: boolean;
      ignoreCooldown?: boolean;
      telemetry?: PlaybackTelemetryMeta;
    }
  ): Promise<PlaybackAck> {
    const abs = await this.resolveFile(filename);
    const ignoreCooldown = opts?.ignoreCooldown ?? false;
    const job = this.makeJob({
      kind: 'normal',
      filename,
      absPath: abs,
      cooldownPolicy: ignoreCooldown ? 'ignore' : 'respect',
      telemetry: opts?.telemetry ?? defaultTelemetry('normal'),
    });

    if (opts?.allowOverlap && this.isPlaying()) {
      return this.preemptAndPlayResolved(job);
    }
    return this.enqueueOrStart(job);
  }

  async preemptAndPlay(
    filename: string,
    telemetry?: PlaybackTelemetryMeta
  ): Promise<StartedPlaybackAck> {
    const abs = await this.resolveFile(filename);
    const job = this.makeJob({
      kind: 'test',
      filename,
      absPath: abs,
      cooldownPolicy: 'ignore',
      telemetry: telemetry ?? defaultTelemetry('test'),
    });
    return this.preemptAndPlayResolved(job);
  }

  private async preemptAndPlayResolved(job: PlaybackJob): Promise<StartedPlaybackAck> {
    const preempted = this.currentPlayback?.id;
    this.clearQueueTimer();

    if (this.currentPlayback) {
      await this.stopCurrent({
        reason: 'preempted',
        advanceQueue: false,
      });
    }

    return this.startPlayback(job, {
      preemptedPlaybackId: preempted,
    });
  }

  private async enqueueOrStart(job: PlaybackJob): Promise<PlaybackAck> {
    if (this.canStartNow(job)) {
      return this.startPlayback(job);
    }

    this.queue.push(job);
    const queued: QueuedPlaybackAck = {
      status: 'queued',
      playbackId: job.id,
      queuedAt: job.requestedAt,
      queuePosition: this.queue.length,
      estimatedStartAfterMs: this.estimateStartAfterMs(job),
    };
    this.logger.info(
      { filename: job.filename, playbackId: job.id, queueLength: this.queue.length },
      'queued audio playback'
    );
    void this.drainQueue();
    return queued;
  }

  private makeJob(input: {
    kind: 'normal' | 'test';
    filename: string;
    absPath: string;
    cooldownPolicy: CooldownPolicy;
    telemetry: PlaybackTelemetryMeta;
  }): PlaybackJob {
    return {
      id: randomUUID(),
      kind: input.kind,
      filename: input.filename,
      absPath: input.absPath,
      requestedAt: Math.floor(Date.now() / 1000),
      cooldownPolicy: input.cooldownPolicy,
      telemetry: input.telemetry,
    };
  }

  private canStartNow(job: PlaybackJob): boolean {
    if (this.currentPlayback) return false;
    if (this.queue.length > 0) return false;
    return this.cooldownRemaining(job.cooldownPolicy === 'ignore') === 0;
  }

  private estimateStartAfterMs(job: PlaybackJob): number | undefined {
    if (job.cooldownPolicy === 'ignore') return 0;
    if (this.currentPlayback) return undefined;
    return this.cooldownRemaining(false) * 1000;
  }

  private cooldownRemaining(ignoreCooldown: boolean): number {
    if (ignoreCooldown) return 0;
    if (this.cfg.cooldownSeconds <= 0) return 0;
    if (this.lastStartedAt == null) return 0;
    const now = Math.floor(Date.now() / 1000);
    return Math.max(0, this.cfg.cooldownSeconds - (now - this.lastStartedAt));
  }

  private async drainQueue(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      if (this.queue.length === 0) {
        this.clearQueueTimer();
        return;
      }
      if (this.currentPlayback) return;

      const next = this.queue[0]!;
      const remaining = this.cooldownRemaining(next.cooldownPolicy === 'ignore');
      if (remaining > 0) {
        this.scheduleDrain(remaining);
        return;
      }

      this.queue.shift();
      try {
        await this.startPlayback(next);
      } catch (err) {
        this.logger.error(
          { err, filename: next.filename, playbackId: next.id },
          'queued audio failed'
        );
      }
    } finally {
      this.draining = false;
    }
  }

  private scheduleDrain(afterSeconds: number): void {
    this.clearQueueTimer();
    this.queueTimer = setTimeout(() => {
      this.queueTimer = null;
      void this.drainQueue();
    }, afterSeconds * 1000);
  }

  private clearQueueTimer(): void {
    if (!this.queueTimer) return;
    clearTimeout(this.queueTimer);
    this.queueTimer = null;
  }

  private async stopCurrent(opts: {
    reason: 'manual_stop' | 'preempted';
    advanceQueue: boolean;
  }): Promise<{ stopped: boolean; playbackId?: string }> {
    const current = this.currentPlayback;
    if (!current) return { stopped: false };

    const playbackId = current.id;
    if (!opts.advanceQueue) {
      this.suppressDrainForPlaybackIds.add(playbackId);
    }

    return new Promise<{ stopped: boolean; playbackId?: string }>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (this.currentPlayback?.id === playbackId) {
          this.currentPlayback = null;
        }
        resolve({ stopped: true, playbackId });
      };

      current.process.once('exit', finish);
      current.process.once('error', finish);
      try {
        current.process.kill();
      } catch (err) {
        this.logger.warn({ err, playbackId, reason: opts.reason }, 'failed to kill playback');
        finish();
      }
    }).finally(() => {
      if (opts.advanceQueue) {
        void this.drainQueue();
      }
    });
  }

  private onPlaybackEnded(
    playbackId: string,
    event: 'exit' | 'error',
    meta: Record<string, unknown>
  ): void {
    if (event === 'exit') {
      this.logger.info({ playbackId, ...meta }, 'audio process exited');
    } else {
      this.logger.error({ playbackId, ...meta }, 'audio process error');
    }

    if (this.currentPlayback?.id !== playbackId) {
      this.suppressDrainForPlaybackIds.delete(playbackId);
      return;
    }

    const finished = this.currentPlayback;
    this.currentPlayback = null;
    const suppress = this.suppressDrainForPlaybackIds.delete(playbackId);
    if (!suppress && event === 'exit' && finished) {
      void this.hooks?.onCompleted?.({
        playbackId: finished.id,
        source: finished.job.telemetry.source,
        filename: finished.job.filename,
        completedAt: Math.floor(Date.now() / 1000),
        correlationId: finished.job.telemetry.correlationId,
        causationId: finished.job.telemetry.causationId,
        moduleId: finished.job.telemetry.moduleId,
        actorUserId: finished.job.telemetry.actorUserId ?? null,
        sessionId: finished.job.telemetry.sessionId ?? null,
      });
    }
    if (!suppress) {
      void this.drainQueue();
    }
  }

  private async startPlayback(
    job: PlaybackJob,
    opts?: { preemptedPlaybackId?: string }
  ): Promise<StartedPlaybackAck> {
    this.clearQueueTimer();
    const [cmd, ...staticArgs] = this.cfg.audioCmd
      .split(' ')
      .filter(Boolean) as [string, ...string[]];
    const args = [...staticArgs, job.absPath];
    this.logger.info(
      { cmd, args, playbackId: job.id, kind: job.kind },
      'spawning audio process'
    );
    const process = spawn(cmd, args, { stdio: 'ignore', windowsHide: true });
    const startedAt = Math.floor(Date.now() / 1000);
    this.currentPlayback = {
      id: job.id,
      job,
      process,
      startedAt,
    };
    this.lastStartedAt = startedAt;

    process.on('exit', (code, signal) => {
      this.onPlaybackEnded(job.id, 'exit', { code, signal, filename: job.filename });
    });
    process.on('error', (err) => {
      this.onPlaybackEnded(job.id, 'error', { err, filename: job.filename });
    });

    return {
      status: 'started',
      playbackId: job.id,
      startedAt,
      ...(opts?.preemptedPlaybackId
        ? { preemptedPlaybackId: opts.preemptedPlaybackId }
        : {}),
    };
  }
}

function defaultTelemetry(kind: 'normal' | 'test'): PlaybackTelemetryMeta {
  return {
    source: kind === 'test' ? { kind: 'agent', id: 'agent.test' } : { kind: 'agent', id: 'agent.play' },
    correlationId: randomUUID(),
  };
}
