import Fastify from 'fastify';
import {
  AGENT_CALLBACK_EVENT_SCHEMA_VERSION,
  AGENT_PROTOCOL_VERSION,
  AGENT_SECRET_HEADER,
  AGENT_SUPPORTED_PLAYBACK_ACK_STATES,
  type AgentResponse,
  type PlaybackAck,
  type StartedPlaybackAck,
  type PlayRequest,
  type TestRequest,
  type VolumeRequest,
  createEngineEvent,
  type EngineEvent,
} from '@sie/shared';
import type { Logger } from '@sie/core';
import { AudioPlayer } from './audio.js';
import { agentConfig } from './config.js';
import { EngineEventReporter } from './engine-event-reporter.js';

export async function buildServer(logger: Logger) {
  const app = Fastify({ logger: false });
  const events = new EngineEventReporter(
    {
      callbackUrl: agentConfig.engineEventCallbackUrl,
      secret: agentConfig.engineEventSecret,
      enabled: agentConfig.engineEventEnabled,
    },
    logger
  );
  const player = new AudioPlayer(
    {
      audioDir: agentConfig.audioDir,
      audioCmd: agentConfig.audioCmd,
      cooldownSeconds: agentConfig.playCooldownSeconds,
    },
    logger,
    {
      onCompleted: async (evt) => {
        const event: EngineEvent = createEngineEvent({
          type: 'playback.completed',
          source: evt.source,
          correlationId: evt.correlationId,
          ...(evt.causationId ? { causationId: evt.causationId } : {}),
          ...(evt.moduleId ? { moduleId: evt.moduleId } : {}),
          connectorId: 'agent-audio',
          payload: {
            playbackId: evt.playbackId,
            filename: evt.filename,
            completedAt: evt.completedAt,
            actorUserId: evt.actorUserId ?? null,
            sessionId: evt.sessionId ?? null,
          },
        });
        await events.emit(event);
      },
    }
  );

  app.addHook('onRequest', async (req, reply) => {
    const provided = req.headers[AGENT_SECRET_HEADER];
    if (provided !== agentConfig.sharedSecret) {
      logger.warn({ ip: req.ip, path: req.url }, 'agent auth failed');
      reply.code(401);
      return reply.send({ ok: false, code: 'unauthorized', message: 'bad secret' });
    }
  });

  app.get('/ping', async () => ({
    ok: true,
    data: {
      pong: true,
      version: agentConfig.version,
      protocol: {
        version: agentConfig.version,
        protocolVersion: AGENT_PROTOCOL_VERSION,
        supportedPlaybackAckStates: AGENT_SUPPORTED_PLAYBACK_ACK_STATES,
        callbackEventSchemaVersion: AGENT_CALLBACK_EVENT_SCHEMA_VERSION,
      },
    },
  }) satisfies AgentResponse);

  app.get('/status', async () => ({
    ok: true,
    data: {
      ...player.status(),
      audioDir: agentConfig.audioDir,
      audioCommand: agentConfig.audioCmd,
      audioCommandBinary: agentConfig.audioCommandReadiness.binary,
      audioCommandAvailable: agentConfig.audioCommandReadiness.available,
      audioCommandPath: agentConfig.audioCommandReadiness.resolvedPath,
      audioCommandMessage: agentConfig.audioCommandReadiness.message,
      version: agentConfig.version,
      protocolVersion: AGENT_PROTOCOL_VERSION,
      callbackEventSchemaVersion: AGENT_CALLBACK_EVENT_SCHEMA_VERSION,
      supportedPlaybackAckStates: AGENT_SUPPORTED_PLAYBACK_ACK_STATES,
    },
  }) satisfies AgentResponse);

  app.post<{ Body: PlayRequest }>('/play', async (req, reply) => {
    try {
      if (req.body?.volume != null) player.setVolume(req.body.volume);
      if (req.body.allowOverlap === true) {
        return {
          ok: true,
          data: { status: 'rejected', reason: 'unsupported' },
        } satisfies AgentResponse<PlaybackAck>;
      }
      const ack = await player.play(req.body.filename, {
        telemetry: req.body.telemetry,
      });
      return { ok: true, data: ack } satisfies AgentResponse<PlaybackAck>;
    } catch (err) {
      const code = (err as Error & { code?: string }).code ?? 'playback_failed';
      reply.code(code === 'invalid_filename' ? 400 : code === 'file_missing' ? 404 : 500);
      return { ok: false, code, message: (err as Error).message } as AgentResponse;
    }
  });

  app.post('/stop', async () => {
    const stopped = await player.stop();
    return { ok: true, data: { stopped } } satisfies AgentResponse<{ stopped: boolean }>;
  });

  app.post<{ Body: VolumeRequest }>('/volume', async (req, reply) => {
    try {
      player.setVolume(req.body.value);
      return { ok: true, data: { value: req.body.value } } satisfies AgentResponse<{ value: number }>;
    } catch (err) {
      reply.code(400);
      return { ok: false, code: 'bad_request', message: (err as Error).message } as AgentResponse;
    }
  });

  app.post<{ Body: TestRequest }>('/test', async (req, reply) => {
    try {
      const ack = await player.preemptAndPlay(req.body.filename, req.body.telemetry);
      return { ok: true, data: ack } satisfies AgentResponse<StartedPlaybackAck>;
    } catch (err) {
      const code = (err as Error & { code?: string }).code ?? 'playback_failed';
      reply.code(code === 'invalid_filename' ? 400 : code === 'file_missing' ? 404 : 500);
      return { ok: false, code, message: (err as Error).message } as AgentResponse;
    }
  });

  app.setNotFoundHandler((_req, reply) => {
    reply.code(404);
    return { ok: false, code: 'bad_request', message: 'unknown command' } as AgentResponse;
  });

  return { app, player };
}
