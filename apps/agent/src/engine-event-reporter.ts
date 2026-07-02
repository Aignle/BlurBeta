import {
  ENGINE_EVENT_SECRET_HEADER,
  type EngineEvent,
} from '@sie/shared';
import type { Logger } from '@sie/core';

const DEFAULT_TIMEOUT_MS = 3000;

export class EngineEventReporter {
  constructor(
    private readonly cfg: { callbackUrl: string; secret: string; enabled: boolean },
    private readonly logger: Logger
  ) {}

  async emit(event: EngineEvent): Promise<void> {
    if (!this.cfg.enabled) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), DEFAULT_TIMEOUT_MS);
    try {
      const res = await fetch(this.cfg.callbackUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [ENGINE_EVENT_SECRET_HEADER]: this.cfg.secret,
        },
        body: JSON.stringify(event),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const body = await res.text();
        this.logger.warn(
          { status: res.status, event: event.type, body: body.slice(0, 200) },
          'failed to emit engine callback event'
        );
      }
    } catch (err) {
      this.logger.warn({ err, event: event.type }, 'engine callback event request failed');
    } finally {
      clearTimeout(t);
    }
  }
}
