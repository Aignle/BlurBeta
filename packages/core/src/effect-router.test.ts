import { describe, expect, it } from 'vitest';
import {
  EffectRouter,
  type ConnectorHealth,
  type OutputConnector,
  type RuntimeStateStore,
} from '@sie/core';
import { getLogger } from '@sie/core';
import {
  eventSource,
  type EffectDispatchCommand,
  type EffectExecutionResult,
  type EngineEvent,
  type EffectTarget,
} from '@sie/shared';

class FakeRuntimeStore implements RuntimeStateStore {
  readonly activeEffects: Array<{ id: string; status: string }> = [];

  upsertCooldown(): void {}
  getCooldown() { return null; }
  listCooldowns() { return []; }
  clearExpiredCooldowns() { return 0; }
  saveActiveEffect(record: { id: string; status: string }): void {
    this.activeEffects.push(record);
  }
  updateActiveEffectStatus(id: string, status: string): void {
    const record = this.activeEffects.find((item) => item.id === id);
    if (record) record.status = status;
  }
  listActiveEffects() { return []; }
  listRecentEffectFailures() { return []; }
  markStaleActiveEffects() { return 0; }
  saveActiveCurse(): void {}
  listActiveCurses() { return []; }
  expireActiveCurses() { return 0; }
  rememberIdempotencyKey() { return true; }
  hasIdempotencyKey() { return false; }
  clearExpiredIdempotencyKeys() { return 0; }
  recordConnectorHealthTransition(): void {}
  getConnectorHealth() { return []; }
  listConnectorStatusEvents() { return []; }
}

class FakeOutputConnector implements OutputConnector<EffectDispatchCommand, EffectExecutionResult> {
  readonly kind = 'output' as const;
  readonly calls: EffectDispatchCommand[] = [];

  constructor(
    public readonly id: string,
    private readonly health: ConnectorHealth,
    private readonly executor: (command: EffectDispatchCommand) => Promise<EffectExecutionResult>
  ) {}

  async start(): Promise<void> {}
  async stop(): Promise<void> {}
  getHealth(): ConnectorHealth {
    return this.health;
  }
  async execute(command: EffectDispatchCommand): Promise<EffectExecutionResult> {
    this.calls.push(command);
    return this.executor(command);
  }
}

describe('EffectRouter', () => {
  it('routes OBS effects to the OBS connector', async () => {
    const runtime = new FakeRuntimeStore();
    const events: EngineEvent[] = [];
    const connector = new FakeOutputConnector(
      'obs',
      healthy('obs'),
      async (command) => ({
        effectId: command.effectId,
        status: 'completed',
        connectorId: 'obs',
      })
    );
    const router = new EffectRouter({
      connectors: { obs: connector },
      runtime,
      emitEvent: (event) => {
        events.push(event);
      },
      logger: getLogger(),
    });

    const result = await router.dispatch(
      {
        kind: 'obs.sceneItem.setVisible',
        target: 'obs',
        payload: { sceneName: 'Main', sourceName: 'Overlay', visible: true },
      },
      {
        source: eventSource('module', 'test.obs'),
      }
    );

    expect(result.connectorId).toBe('obs');
    expect(connector.calls).toHaveLength(1);
    expect(connector.calls[0]?.intent.kind).toBe('obs.sceneItem.setVisible');
    expect(events.map((event) => event.type)).toEqual([
      'effect.requested',
      'effect.dispatched',
      'effect.completed',
    ]);
  });

  it('routes overlay effects to the overlay connector', async () => {
    const connector = new FakeOutputConnector(
      'overlay-tcp',
      healthy('overlay-tcp'),
      async (command) => ({
        effectId: command.effectId,
        status: 'completed',
        connectorId: 'overlay-tcp',
      })
    );
    const router = makeRouter({ overlay: connector });
    await router.dispatch(
      {
        kind: 'overlay.curse.show',
        target: 'overlay',
        payload: { curseId: 'curse-1', label: 'Fog', durationMs: 3000 },
      },
      { source: eventSource('module', 'test.overlay') }
    );
    expect(connector.calls[0]?.intent.target).toBe('overlay');
  });

  it('routes serial effects and preserves correlation and causation ids', async () => {
    const events: EngineEvent[] = [];
    const connector = new FakeOutputConnector(
      'serial',
      healthy('serial'),
      async (command) => ({
        effectId: command.effectId,
        status: 'timed_out',
        connectorId: 'serial',
        message: 'ack timeout',
      })
    );
    const router = new EffectRouter({
      connectors: { arduino: connector },
      runtime: new FakeRuntimeStore(),
      emitEvent: (event) => {
        events.push(event);
      },
      logger: getLogger(),
    });

    const result = await router.dispatch(
      {
        kind: 'serial.command',
        target: 'arduino',
        payload: { command: 'SPRAY' },
      },
      {
        source: eventSource('module', 'test.serial'),
        correlationId: 'corr-123',
        causationId: 'cause-456',
      }
    );

    expect(result.status).toBe('timed_out');
    expect(connector.calls[0]?.correlationId).toBe('corr-123');
    expect(connector.calls[0]?.causationId).toBe('cause-456');
    expect(events.at(-1)?.correlationId).toBe('corr-123');
    expect(events.at(-1)?.causationId).toBe('cause-456');
    expect(events.at(-1)?.type).toBe('effect.failed');
  });

  it('routes audio effects to the agent connector', async () => {
    const connector = new FakeOutputConnector(
      'agent-audio',
      healthy('agent-audio'),
      async (command) => ({
        effectId: command.effectId,
        status: 'accepted',
        connectorId: 'agent-audio',
      })
    );
    const router = makeRouter({ agent: connector });
    const result = await router.dispatch(
      {
        kind: 'audio.play',
        target: 'agent',
        payload: { filename: 'theme.mp3', mode: 'normal' },
      },
      { source: eventSource('module', 'test.audio') }
    );
    expect(result.status).toBe('accepted');
    expect(connector.calls[0]?.intent.kind).toBe('audio.play');
  });

  it('handles dry-run mode without calling the connector', async () => {
    const connector = new FakeOutputConnector(
      'obs',
      healthy('obs'),
      async () => {
        throw new Error('should not run');
      }
    );
    const router = makeRouter({ obs: connector });
    const result = await router.dispatch(
      {
        kind: 'obs.reset',
        target: 'obs',
        payload: {},
      },
      {
        source: eventSource('operator', 'dry-run'),
        dryRun: true,
      }
    );
    expect(result.status).toBe('dry_run');
    expect(connector.calls).toHaveLength(0);
  });

  it('handles missing connectors cleanly', async () => {
    const router = makeRouter({});
    const result = await router.dispatch(
      {
        kind: 'overlay.clear',
        target: 'overlay',
        payload: {},
      },
      { source: eventSource('module', 'missing.connector') }
    );
    expect(result.status).toBe('failed');
    expect(result.connectorId).toBe('missing:overlay');
  });
});

function makeRouter(
  connectors: Partial<Record<EffectTarget, OutputConnector<EffectDispatchCommand, EffectExecutionResult>>>
) {
  return new EffectRouter({
    connectors,
    runtime: new FakeRuntimeStore(),
    emitEvent: () => {},
    logger: getLogger(),
  });
}

function healthy(connectorId: string): ConnectorHealth {
  return {
    connectorId,
    status: 'healthy',
    since: new Date().toISOString(),
  };
}
