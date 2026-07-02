/**
 * HTTP routes for the dashboard. Mounted at /api/walkon by the engine.
 * Server-rendered HTML pages live in apps/engine/src/dashboard/views.ts.
 */

import type { FastifyInstance } from 'fastify';
import type { ModuleContext } from '@sie/core';
import type { WalkonService } from './service.js';
import type { NominationStatus } from '@sie/shared';

export function registerRoutes(
  ctx: ModuleContext,
  app: FastifyInstance,
  svc: WalkonService
): void {
  app.get('/api/walkon/nominations', async (req) => {
    const status = (req.query as { status?: NominationStatus }).status;
    if (!status) {
      return {
        voting: svc.listByStatus('voting'),
        queued: svc.listByStatus('queued'),
        ready: svc.listByStatus('ready'),
        rejected: svc.listByStatus('rejected', 20),
      };
    }
    return svc.listByStatus(status);
  });

  app.post<{ Params: { id: string }; Body: { filename: string } }>(
    '/api/walkon/nominations/:id/ready',
    async (req, reply) => {
      try {
        svc.markReady({
          actorUserId: 0, // TODO: dashboard auth -> resolve actor
          nominationId: Number(req.params.id),
          filename: req.body.filename,
        });
        return { ok: true };
      } catch (err) {
        reply.code(400);
        return { ok: false, message: (err as Error).message };
      }
    }
  );

  app.post<{ Params: { id: string }; Body: { reason: string } }>(
    '/api/walkon/nominations/:id/reject',
    async (req, reply) => {
      try {
        svc.reject({
          actorUserId: 0,
          nominationId: Number(req.params.id),
          reason: req.body.reason,
        });
        return { ok: true };
      } catch (err) {
        reply.code(400);
        return { ok: false, message: (err as Error).message };
      }
    }
  );

  app.post<{ Params: { id: string }; Body: { start: string; end: string } }>(
    '/api/walkon/nominations/:id/timestamp',
    async (req, reply) => {
      try {
        const start = String(req.body.start ?? '').trim();
        const end = String(req.body.end ?? '').trim();
        if (!start || !end) {
          throw new Error('Body must include start and end timestamps.');
        }
        svc.changeTimestamp({
          actorUserId: 0,
          nominationId: Number(req.params.id),
          range: `${start}-${end}`,
        });
        return { ok: true };
      } catch (err) {
        reply.code(400);
        return { ok: false, message: (err as Error).message };
      }
    }
  );

  app.post<{ Params: { userId: string } }>(
    '/api/walkon/songs/:userId/disable',
    async (req) => {
      svc.disableSong({ actorUserId: 0, targetUserId: Number(req.params.userId) });
      return { ok: true };
    }
  );

  app.post<{ Params: { userId: string } }>(
    '/api/walkon/songs/:userId/test',
    async (req, reply) => {
      const r = await svc.testPlay(Number(req.params.userId));
      if (!r.ok) reply.code(502);
      return r;
    }
  );

  app.post<{ Params: { userId: string } }>(
    '/api/walkon/played/:userId/reset',
    async (req) => {
      svc.resetPlayed({ actorUserId: 0, targetUserId: Number(req.params.userId) });
      return { ok: true };
    }
  );
}
