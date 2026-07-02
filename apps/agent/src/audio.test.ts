import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import type { Logger } from '@sie/core';

class FakeChildProcess extends EventEmitter {
  kill(): boolean {
    this.emit('exit', 0, null);
    return true;
  }
}

const spawned: FakeChildProcess[] = [];

vi.mock('node:child_process', () => ({
  spawn: vi.fn(() => {
    const child = new FakeChildProcess();
    spawned.push(child);
    return child as unknown as ChildProcess;
  }),
}));

import { spawn } from 'node:child_process';
import { AudioPlayer } from './audio.js';

const loggerStub = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;

function createAudioDirWithFiles(files: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'sie-audio-'));
  for (const f of files) {
    writeFileSync(join(dir, f), 'fake audio content');
  }
  return dir;
}

function spawnedPathAt(callIndex: number): string {
  const call = vi.mocked(spawn).mock.calls[callIndex];
  if (!call) return '';
  const args = call[1] as string[];
  return args[args.length - 1] ?? '';
}

describe('AudioPlayer contract behavior', () => {
  let audioDir: string;

  beforeEach(() => {
    audioDir = createAudioDirWithFiles(['a.mp3', 'b.mp3', 't.mp3']);
    spawned.length = 0;
    vi.clearAllMocks();
  });

  afterEach(() => {
    rmSync(audioDir, { recursive: true, force: true });
    vi.useRealTimers();
  });

  it('returns queued ack instead of synthetic startedAt when busy', async () => {
    const player = new AudioPlayer(
      { audioDir, audioCmd: 'ffplay -nodisp', cooldownSeconds: 0 },
      loggerStub
    );

    const first = await player.play('a.mp3');
    const second = await player.play('b.mp3');

    expect(first.status).toBe('started');
    expect(second.status).toBe('queued');
    if (second.status === 'queued') {
      expect(second.queuePosition).toBe(1);
      expect(second.queuedAt).toBeTypeOf('number');
    }
  });

  it('respects cooldown before queued playback starts', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));

    const player = new AudioPlayer(
      { audioDir, audioCmd: 'ffplay -nodisp', cooldownSeconds: 10 },
      loggerStub
    );

    await player.play('a.mp3');
    spawned[0]!.emit('exit', 0, null);
    await player.play('b.mp3');

    expect(vi.mocked(spawn)).toHaveBeenCalledTimes(1);
    expect(player.status().queueLength).toBe(1);

    await vi.advanceTimersByTimeAsync(9000);
    expect(vi.mocked(spawn)).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(vi.mocked(spawn)).toHaveBeenCalledTimes(2);
    expect(player.status().queueLength).toBe(0);
  });

  it('preempts current playback and jumps queued backlog for /test', async () => {
    const player = new AudioPlayer(
      { audioDir, audioCmd: 'ffplay -nodisp', cooldownSeconds: 0 },
      loggerStub
    );

    await player.play('a.mp3');
    await player.play('b.mp3');

    const testAck = await player.preemptAndPlay('t.mp3');

    expect(testAck.status).toBe('started');
    expect(vi.mocked(spawn)).toHaveBeenCalledTimes(2);
    expect(spawnedPathAt(1)).toMatch(/[\\/]t\.mp3$/);
    expect(player.status().currentFile).toBe('t.mp3');
    expect(player.status().queueLength).toBe(1);

    spawned[1]!.emit('exit', 0, null);
    expect(vi.mocked(spawn)).toHaveBeenCalledTimes(3);
    expect(spawnedPathAt(2)).toMatch(/[\\/]b\.mp3$/);
  });

  it('emits completion telemetry when the playback process exits', async () => {
    const onCompleted = vi.fn();
    const player = new AudioPlayer(
      { audioDir, audioCmd: 'ffplay -nodisp', cooldownSeconds: 0 },
      loggerStub,
      { onCompleted }
    );

    const ack = await player.play('a.mp3', {
      telemetry: {
        source: { kind: 'module', id: 'walkon' },
        correlationId: 'corr-audio-complete',
        causationId: 'effect-1',
        moduleId: 'walkon',
        actorUserId: 42,
        sessionId: 7,
      },
    });
    expect(ack.status).toBe('started');

    spawned[0]!.emit('exit', 0, null);

    expect(onCompleted).toHaveBeenCalledTimes(1);
    expect(onCompleted).toHaveBeenCalledWith({
      playbackId: ack.status === 'started' ? ack.playbackId : expect.any(String),
      source: { kind: 'module', id: 'walkon' },
      filename: 'a.mp3',
      completedAt: expect.any(Number),
      correlationId: 'corr-audio-complete',
      causationId: 'effect-1',
      moduleId: 'walkon',
      actorUserId: 42,
      sessionId: 7,
    });
  });

  it('does not emit completion telemetry for preempted playback', async () => {
    const onCompleted = vi.fn();
    const player = new AudioPlayer(
      { audioDir, audioCmd: 'ffplay -nodisp', cooldownSeconds: 0 },
      loggerStub,
      { onCompleted }
    );

    await player.play('a.mp3', {
      telemetry: {
        source: { kind: 'module', id: 'walkon' },
        correlationId: 'corr-preempted',
      },
    });
    await player.preemptAndPlay('t.mp3', {
      source: { kind: 'module', id: 'walkon.test' },
      correlationId: 'corr-test',
    });

    expect(onCompleted).not.toHaveBeenCalled();

    spawned[1]!.emit('exit', 0, null);

    expect(onCompleted).toHaveBeenCalledTimes(1);
    expect(onCompleted).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: 't.mp3',
        correlationId: 'corr-test',
      })
    );
  });

  it('ignores stale exit from preempted playback', async () => {
    const player = new AudioPlayer(
      { audioDir, audioCmd: 'ffplay -nodisp', cooldownSeconds: 0 },
      loggerStub
    );

    await player.play('a.mp3');
    await player.play('b.mp3');
    await player.preemptAndPlay('t.mp3');

    // Simulate a late/stale exit signal from the preempted process A.
    spawned[0]!.emit('exit', 0, null);
    expect(player.status().currentFile).toBe('t.mp3');
    expect(vi.mocked(spawn)).toHaveBeenCalledTimes(2);

    spawned[1]!.emit('exit', 0, null);
    expect(vi.mocked(spawn)).toHaveBeenCalledTimes(3);
    expect(spawnedPathAt(2)).toMatch(/[\\/]b\.mp3$/);
  });
});
