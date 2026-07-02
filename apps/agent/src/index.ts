import { getLogger } from '@sie/core';
import { agentConfig } from './config.js';
import { buildServer } from './server.js';

async function main() {
  const logger = getLogger().child({ app: 'agent' });
  logger.info(
    {
      port: agentConfig.port,
      audioDir: agentConfig.audioDir,
      cooldownSeconds: agentConfig.playCooldownSeconds,
      engineEventEnabled: agentConfig.engineEventEnabled,
    },
    'starting agent'
  );

  const { app } = await buildServer(logger);

  await app.listen({ host: agentConfig.host, port: agentConfig.port });
  logger.info(`agent listening on http://${agentConfig.host}:${agentConfig.port}`);

  const shutdown = async (sig: string) => {
    logger.info({ sig }, 'shutting down');
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('agent failed to start:', err);
  process.exit(1);
});
