import { pino, type Logger } from 'pino';

let root: Logger | undefined;

export function getLogger(): Logger {
  if (root) return root;
  const isDev = process.env.NODE_ENV !== 'production';
  root = pino({
    level: process.env.LOG_LEVEL ?? 'info',
    ...(isDev
      ? {
          transport: {
            target: 'pino-pretty',
            options: { colorize: true, translateTime: 'SYS:HH:MM:ss.l' },
          },
        }
      : {}),
  });
  return root;
}

export type { Logger };
