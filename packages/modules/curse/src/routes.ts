import type { FastifyInstance } from 'fastify';
import type { ModuleContext } from '@sie/core';
import { DEFAULT_TEST_VIEWER } from './fixtures.js';
import { CurseService } from './service.js';

export function registerRoutes(
  _ctx: ModuleContext,
  app: FastifyInstance,
  service: CurseService
): void {
  app.get('/api/curse/state', async () => service.getState());

  app.post('/api/curse/test/apply', async (req, reply) => {
    const body = ((req.body ?? {}) as Record<string, unknown>);
    try {
      const curseType =
        typeof body.curseType === 'string' && body.curseType.trim().length > 0
          ? (body.curseType.trim() as 'galaxy_clarity')
          : 'galaxy_clarity';
      const viewer = parseViewer(body.viewer);
      const result = await service.applyTestCurse(
        {
          curseType,
          ...(viewer ? { viewer } : {}),
          ignoreCooldowns: body.ignoreCooldowns === true,
        },
        extractRouteMeta(body)
      );
      return { ok: true, result };
    } catch (err) {
      reply.code(400);
      return {
        ok: false,
        code: 'bad_request',
        message: err instanceof Error ? err.message : 'invalid request',
      };
    }
  });

  app.post('/api/curse/clear', async (req, reply) => {
    const body = ((req.body ?? {}) as Record<string, unknown>);
    try {
      const result = await service.clearActiveCurses(extractRouteMeta(body));
      return { ok: true, result };
    } catch (err) {
      reply.code(500);
      return {
        ok: false,
        code: 'internal_error',
        message: err instanceof Error ? err.message : 'clear failed',
      };
    }
  });

  app.post('/api/curse/clarity', async (req, reply) => {
    const body = ((req.body ?? {}) as Record<string, unknown>);
    const delta = Number(body.delta);
    if (!Number.isFinite(delta)) {
      reply.code(400);
      return {
        ok: false,
        code: 'bad_request',
        message: 'delta must be numeric',
      };
    }
    const state = await service.adjustClarity(
      delta,
      typeof body.reason === 'string' && body.reason.trim().length > 0
        ? body.reason.trim()
        : 'operator adjustment',
      extractRouteMeta(body)
    );
    return { ok: true, state };
  });
}

function parseViewer(raw: unknown) {
  if (raw == null) return DEFAULT_TEST_VIEWER;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('viewer must be an object');
  }
  const body = raw as Record<string, unknown>;
  return {
    platform:
      body.platform === 'manual' ||
      body.platform === 'fixture' ||
      body.platform === 'tiktok' ||
      body.platform === 'twitch'
        ? body.platform
        : DEFAULT_TEST_VIEWER.platform,
    ...(typeof body.platformUserId === 'string' && body.platformUserId.trim().length > 0
      ? { platformUserId: body.platformUserId.trim() }
      : {}),
    ...(typeof body.displayName === 'string' && body.displayName.trim().length > 0
      ? { displayName: body.displayName.trim() }
      : {}),
    ...(typeof body.username === 'string' && body.username.trim().length > 0
      ? { username: body.username.trim() }
      : {}),
  };
}

function extractRouteMeta(body: Record<string, unknown>) {
  return {
    ...(typeof body.correlationId === 'string' && body.correlationId.trim().length > 0
      ? { correlationId: body.correlationId.trim() }
      : {}),
    ...(typeof body.causationId === 'string' && body.causationId.trim().length > 0
      ? { causationId: body.causationId.trim() }
      : {}),
    ...(typeof body.actorUserId === 'number' ? { actorUserId: body.actorUserId } : {}),
    ...(typeof body.sessionId === 'number' ? { sessionId: body.sessionId } : {}),
  };
}
