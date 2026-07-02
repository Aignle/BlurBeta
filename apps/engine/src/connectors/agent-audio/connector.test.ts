import { describe, expect, it } from 'vitest';
import { AgentAudioOutputConnector } from './index.js';
import type { AgentClient } from '@sie/core';
import type { EffectDispatchCommand, PlaybackAck, StartedPlaybackAck } from '@sie/shared';
import { eventSource } from '@sie/shared';

describe('AgentAudioOutputConnector', () => {
  it('maps started acknowledgements to started results', async () => {
    const connector = new AgentAudioOutputConnector(
      fakeAgent({
        playResult: {
          ok: true,
          ack: { status: 'started', playbackId: 'p1', startedAt: 123 },
          status: 'started',
          playbackId: 'p1',
          startedAt: 123,
        },
      }),
      { liveMode: false }
    );

    await connector.start();
    const result = await connector.execute(command('normal'));
    expect(result.status).toBe('started');
    expect(result.details?.playbackId).toBe('p1');
    expect(result.details).not.toHaveProperty('playbackStatus');
  });

  it('maps queued acknowledgements to accepted results', async () => {
    const connector = new AgentAudioOutputConnector(
      fakeAgent({
        playResult: {
          ok: true,
          ack: { status: 'queued', playbackId: 'p2', queuedAt: 456, queuePosition: 2 },
          status: 'queued',
          playbackId: 'p2',
          queuedAt: 456,
          queuePosition: 2,
        },
      }),
      { liveMode: false }
    );

    await connector.start();
    const result = await connector.execute(command('normal'));
    expect(result.status).toBe('accepted');
    expect(result.details?.queuePosition).toBe(2);
    expect(result.details).not.toHaveProperty('playbackStatus');
  });

  it('maps rejected acknowledgements to failed results', async () => {
    const connector = new AgentAudioOutputConnector(
      fakeAgent({
        playResult: {
          ok: false,
          ack: { status: 'rejected', reason: 'unsupported' },
          status: 'rejected',
          reason: 'unsupported',
          code: 'bad_request',
          message: 'nope',
        },
      }),
      { liveMode: false }
    );

    await connector.start();
    const result = await connector.execute(command('normal'));
    expect(result.status).toBe('failed');
    expect(result.details?.reason).toBe('unsupported');
  });

  it('maps strict preemption test plays to started results', async () => {
    const connector = new AgentAudioOutputConnector(
      fakeAgent({
        playResult: {
          ok: true,
          ack: { status: 'started', playbackId: 'ignored', startedAt: 1 },
          status: 'started',
          playbackId: 'ignored',
          startedAt: 1,
        },
        testResult: {
          ok: true,
          ack: {
            status: 'started',
            playbackId: 'ptest',
            startedAt: 999,
            preemptedPlaybackId: 'old-playback',
          },
        },
      }),
      { liveMode: false }
    );

    await connector.start();
    const result = await connector.execute(command('test'));
    expect(result.status).toBe('started');
    expect(result.details?.mode).toBe('test');
    expect(result.details?.preemptedPlaybackId).toBe('old-playback');
  });
});

function command(mode: 'normal' | 'test' | 'preempt'): EffectDispatchCommand {
  return {
    effectId: 'effect-1',
    requestedAt: new Date().toISOString(),
    correlationId: 'corr-1',
    source: eventSource('module', 'walkon.test'),
    dryRun: false,
    intent: {
      kind: 'audio.play',
      target: 'agent',
      payload: {
        filename: 'theme.mp3',
        mode,
      },
    },
  };
}

function fakeAgent(opts: {
  playResult: {
    ok: boolean;
    ack?: PlaybackAck;
    status?: PlaybackAck['status'];
    playbackId?: string;
    code?: string;
    message?: string;
    reason?: 'cooldown' | 'invalid_request' | 'engine_busy' | 'unsupported';
    queuePosition?: number;
    queuedAt?: number;
    startedAt?: number;
    attempts?: number;
    retried?: boolean;
  };
  testResult?: {
    ok: boolean;
    ack?: StartedPlaybackAck;
    code?: string;
    message?: string;
  };
}): AgentClient {
  return {
    async ping() {
      return true;
    },
    async pingInfo() {
      return {
        version: '0.1.0',
        protocolVersion: 2,
        supportedPlaybackAckStates: ['started', 'queued', 'rejected'],
        callbackEventSchemaVersion: 1,
      };
    },
    async play() {
      return opts.playResult;
    },
    async stop() {},
    async test() {
      return (
        opts.testResult ?? {
          ok: true,
          ack: { status: 'started', playbackId: 'ptest', startedAt: 999 },
        }
      );
    },
    async status() {
      return {
        playing: false,
        currentFile: null,
        queueLength: 0,
        cooldownRemainingSeconds: 0,
        version: '0.1.0',
        protocolVersion: 2,
        callbackEventSchemaVersion: 1,
        supportedPlaybackAckStates: ['started', 'queued', 'rejected'],
      };
    },
  };
}
