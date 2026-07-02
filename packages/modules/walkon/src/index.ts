/**
 * Walk-On Songs module entry. The engine imports `walkonModule` and registers it.
 *
 * To add a new module: copy this file to packages/modules/<your>/src/index.ts,
 * implement the same Module interface, then add it to apps/engine/src/modules/loader.ts.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import type { Module, ModuleContext } from '@sie/core';
import { WalkonService } from './service.js';
import { registerCommands } from './commands.js';
import { registerRoutes } from './routes.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

let svc: WalkonService | null = null;

export const walkonModule: Module = {
  id: 'walkon',
  name: 'Walk-On Songs',

  migrations: [
    {
      id: 'walkon_001_init',
      sql: readFileSync(resolve(__dirname, '../src/migrations/001_walkon.sql'), 'utf8'),
    },
  ],

  init(ctx: ModuleContext) {
    svc = new WalkonService(ctx);
    ctx.logger.info('walkon module initialised');
  },

  registerCommands(ctx: ModuleContext) {
    if (!svc) throw new Error('walkon: init() not called yet');
    registerCommands(ctx, svc);
  },

  registerRoutes(ctx, app) {
    if (!svc) throw new Error('walkon: init() not called yet');
    registerRoutes(ctx, app, svc);
  },

  registerEvents(ctx: ModuleContext) {
    if (!svc) throw new Error('walkon: init() not called yet');
    const local = svc;

    // First message of the stream → try to play walk-on.
    ctx.events.on('user.firstMessage', async ({ userId }) => {
      try {
        await local.playForUserIfEligible(userId);
      } catch (err) {
        ctx.logger.error({ err }, 'walkon firstMessage handler failed');
      }
    });
  },
};

// Re-export a few things so the engine's dashboard can render walk-on data
// without poking into private internals.
export { WalkonService } from './service.js';
