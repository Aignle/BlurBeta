import type { DiscordClient, Logger } from '@sie/core';

export class DiscordWebhookClient implements DiscordClient {
  constructor(
    private readonly cfg: { webhookUrl: string; enabled: boolean },
    private readonly logger: Logger
  ) {}

  async postWebhook(payload: { content?: string; embeds?: unknown[] }): Promise<void> {
    if (!this.cfg.enabled) {
      this.logger.debug('discord disabled; skipping webhook');
      return;
    }
    try {
      const res = await fetch(this.cfg.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const txt = await res.text();
        this.logger.warn({ status: res.status, body: txt.slice(0, 200) }, 'discord webhook non-2xx');
      }
    } catch (err) {
      this.logger.warn({ err }, 'discord webhook failed');
    }
  }
}
