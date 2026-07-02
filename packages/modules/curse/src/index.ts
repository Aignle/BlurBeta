import type { Module, ModuleContext } from '@sie/core';
import { CurseService } from './service.js';
import { registerRoutes } from './routes.js';

let svc: CurseService | null = null;

export const curseModule: Module = {
  id: 'curse',
  name: 'Curse Module',

  init(ctx: ModuleContext) {
    svc = new CurseService(ctx);
    ctx.logger.info('curse module initialised');
  },

  registerRoutes(ctx, app) {
    if (!svc) throw new Error('curse: init() not called yet');
    registerRoutes(ctx, app, svc);
  },

  registerEvents(ctx: ModuleContext) {
    if (!svc) throw new Error('curse: init() not called yet');
    const local = svc;
    ctx.events.on('intake.viewer.gift', async (event) => {
      await local.onGift(event);
    });
    ctx.events.on('intake.viewer.like', async (event) => {
      await local.onLike(event);
    });
    ctx.events.on('intake.viewer.follow', async (event) => {
      await local.onFollow(event);
    });
    ctx.events.on('intake.viewer.message', async (event) => {
      await local.onMessage(event);
    });
  },

  shutdown() {
    svc?.shutdown();
    svc = null;
  },
};

export function getCurseService(): CurseService | null {
  return svc;
}

export { CurseService } from './service.js';
export * from './types.js';
export {
  defaultLiveTikTokGateState,
  loadLiveTikTokGateState,
  saveLiveTikTokGateState,
} from './persistence.js';
