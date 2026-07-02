import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLogger, type ConnectorHealth } from '@sie/core';
import { eventSource, type EffectDispatchCommand } from '@sie/shared';
import { ObsOutputConnector, type ObsConnectorConfig, type ObsWebSocketLike } from './index.js';

class FakeObsWebSocketClient
  extends EventEmitter
  implements ObsWebSocketLike
{
  readonly connectCalls: Array<{ url?: string; password?: string }> = [];
  readonly requestCalls: Array<{ requestType: string; requestData?: Record<string, unknown> }> = [];
  disconnectCalls = 0;
  connectPlan: Array<{ ok: true; info?: Record<string, unknown> } | { ok: false; error: Error }> = [];
  requestHandler: (requestType: string, requestData?: Record<string, unknown>) => Promise<any> =
    async () => undefined;

  async connect(url?: string, password?: string): Promise<{ obsWebSocketVersion?: string; negotiatedRpcVersion?: number; }> {
    this.connectCalls.push({ url, password });
    const step = this.connectPlan.shift() ?? { ok: true, info: {} };
    if (!step.ok) {
      throw step.error;
    }
    return step.info ?? {};
  }

  async disconnect(): Promise<void> {
    this.disconnectCalls += 1;
  }

  async call(requestType: string, requestData?: Record<string, unknown>): Promise<any> {
    this.requestCalls.push({ requestType, requestData });
    return this.requestHandler(requestType, requestData);
  }
}

describe('ObsOutputConnector', () => {
  let client: FakeObsWebSocketClient;
  let healthTransitions: ConnectorHealth[];

  beforeEach(() => {
    vi.useFakeTimers();
    client = new FakeObsWebSocketClient();
    healthTransitions = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns dry_run for scene item visibility in dry-run mode', async () => {
    const connector = createConnector(
      { dryRun: true },
      client,
      healthTransitions
    );

    await connector.start();
    const result = await connector.execute(sceneItemCommand(true));

    expect(result.status).toBe('dry_run');
    expect(client.requestCalls).toHaveLength(0);
  });

  it('returns dry_run for source filter toggles in dry-run mode', async () => {
    const connector = createConnector(
      { dryRun: true },
      client,
      healthTransitions
    );

    await connector.start();
    const result = await connector.execute(filterCommand(true));

    expect(result.status).toBe('dry_run');
    expect(client.requestCalls).toHaveLength(0);
  });

  it('executes the real scene item visibility request sequence', async () => {
    client.connectPlan = [{ ok: true, info: { obsWebSocketVersion: '5.5.0', negotiatedRpcVersion: 1 } }];
    client.requestHandler = async (requestType) => {
      if (requestType === 'GetVersion') {
        return { obsVersion: '31.0.0', obsWebSocketVersion: '5.5.0' };
      }
      if (requestType === 'GetSceneItemId') {
        return { sceneItemId: 88 };
      }
      return undefined;
    };
    const connector = createConnector({}, client, healthTransitions);

    await connector.start();
    const result = await connector.execute(sceneItemCommand(false));

    expect(result.status).toBe('completed');
    expect(client.requestCalls.map((call) => call.requestType)).toEqual([
      'GetVersion',
      'GetSceneItemId',
      'SetSceneItemEnabled',
    ]);
    expect(client.requestCalls[1]?.requestData).toEqual({
      sceneName: 'Main',
      sourceName: 'Camera Overlay',
    });
    expect(client.requestCalls[2]?.requestData).toEqual({
      sceneName: 'Main',
      sceneItemId: 88,
      sceneItemEnabled: false,
    });
  });

  it('executes the real source filter toggle request', async () => {
    client.connectPlan = [{ ok: true, info: { obsWebSocketVersion: '5.5.0', negotiatedRpcVersion: 1 } }];
    client.requestHandler = async (requestType) => {
      if (requestType === 'GetVersion') {
        return { obsVersion: '31.0.0', obsWebSocketVersion: '5.5.0' };
      }
      return undefined;
    };
    const connector = createConnector({}, client, healthTransitions);

    await connector.start();
    const result = await connector.execute(filterCommand(false));

    expect(result.status).toBe('completed');
    expect(client.requestCalls.map((call) => call.requestType)).toEqual([
      'GetVersion',
      'SetSourceFilterEnabled',
    ]);
    expect(client.requestCalls[1]?.requestData).toEqual({
      sourceName: 'Webcam',
      filterName: 'Blur',
      filterEnabled: false,
    });
  });

  it('returns failed when a scene item cannot be found', async () => {
    client.connectPlan = [{ ok: true, info: {} }];
    client.requestHandler = async (requestType) => {
      if (requestType === 'GetVersion') {
        return { obsVersion: '31.0.0', obsWebSocketVersion: '5.5.0' };
      }
      if (requestType === 'GetSceneItemId') {
        return {};
      }
      return undefined;
    };
    const connector = createConnector({}, client, healthTransitions);

    await connector.start();
    const result = await connector.execute(sceneItemCommand(true));

    expect(result.status).toBe('failed');
    expect(result.message).toContain('scene item not found');
  });

  it('returns failed when the OBS client rejects a request', async () => {
    client.connectPlan = [{ ok: true, info: {} }];
    client.requestHandler = async (requestType) => {
      if (requestType === 'GetVersion') {
        return { obsVersion: '31.0.0', obsWebSocketVersion: '5.5.0' };
      }
      if (requestType === 'SetSourceFilterEnabled') {
        throw new Error('OBS rejected the filter change');
      }
      return undefined;
    };
    const connector = createConnector({}, client, healthTransitions);

    await connector.start();
    const result = await connector.execute(filterCommand(true));

    expect(result.status).toBe('failed');
    expect(result.message).toContain('OBS rejected the filter change');
  });

  it('fails fast while disconnected', async () => {
    client.connectPlan = [{ ok: false, error: new Error('connection refused') }];
    const connector = createConnector({}, client, healthTransitions);

    await connector.start();
    const result = await connector.execute(sceneItemCommand(true));

    expect(result.status).toBe('failed');
    expect(result.message).toContain('OBS is not connected');
    expect(connector.getHealth().status).toBe('degraded');
  });

  it('updates health on disconnect and reconnect', async () => {
    client.connectPlan = [
      { ok: true, info: { obsWebSocketVersion: '5.5.0', negotiatedRpcVersion: 1 } },
      { ok: true, info: { obsWebSocketVersion: '5.5.0', negotiatedRpcVersion: 1 } },
    ];
    client.requestHandler = async (requestType) => {
      if (requestType === 'GetVersion') {
        return { obsVersion: '31.0.0', obsWebSocketVersion: '5.5.0' };
      }
      return undefined;
    };
    const connector = createConnector(
      {
        reconnectBaseDelayMs: 10,
        reconnectMaxDelayMs: 10,
      },
      client,
      healthTransitions
    );

    await connector.start();
    expect(connector.getHealth().status).toBe('healthy');

    client.emit('ConnectionClosed', new Error('socket closed'));
    expect(['disconnected', 'degraded']).toContain(connector.getHealth().status);

    await vi.advanceTimersByTimeAsync(10);
    await Promise.resolve();

    expect(client.connectCalls).toHaveLength(2);
    expect(connector.getHealth().status).toBe('healthy');
    expect(
      healthTransitions.some((health) => health.status === 'degraded')
    ).toBe(true);
  });

  it('applies the configured OBS reset plan for obs.reset', async () => {
    client.connectPlan = [{ ok: true, info: {} }];
    client.requestHandler = async (requestType) => {
      if (requestType === 'GetVersion') {
        return { obsVersion: '31.0.0', obsWebSocketVersion: '5.5.0' };
      }
      if (requestType === 'GetSceneItemId') {
        return { sceneItemId: 44 };
      }
      return undefined;
    };
    const connector = createConnector(
      {
        resetSceneItems: [
          { sceneName: 'Main', sourceName: 'Alert Overlay', visible: false },
        ],
        resetFilters: [
          { sourceName: 'Webcam', filterName: 'Blur', enabled: false },
        ],
      },
      client,
      healthTransitions
    );

    await connector.start();
    const result = await connector.execute(resetCommand());

    expect(result.status).toBe('completed');
    expect(result.details?.sceneItemResetCount).toBe(1);
    expect(result.details?.filterResetCount).toBe(1);
    expect(client.requestCalls.map((call) => call.requestType)).toEqual([
      'GetVersion',
      'GetSceneItemId',
      'SetSceneItemEnabled',
      'SetSourceFilterEnabled',
    ]);
  });
});

function createConnector(
  overrides: Partial<ObsConnectorConfig>,
  client: FakeObsWebSocketClient,
  healthTransitions: ConnectorHealth[]
): ObsOutputConnector {
  return new ObsOutputConnector(
    {
      enabled: true,
      dryRun: false,
      url: 'ws://127.0.0.1:4455',
      password: 'top-secret',
      reconnectBaseDelayMs: 100,
      reconnectMaxDelayMs: 1000,
      connectTimeoutMs: 1000,
      requestTimeoutMs: 1000,
      resetSceneItems: [],
      resetFilters: [],
      ...overrides,
    },
    (health) => {
      healthTransitions.push(health);
    },
    {
      createClient: () => client,
      logger: getLogger(),
    }
  );
}

function baseCommand(): Omit<EffectDispatchCommand, 'intent'> {
  return {
    effectId: 'effect-1',
    requestedAt: new Date().toISOString(),
    correlationId: 'corr-1',
    causationId: 'cause-1',
    source: eventSource('module', 'obs.test'),
    moduleId: 'obs-test',
    dryRun: false,
  };
}

function sceneItemCommand(visible: boolean): EffectDispatchCommand {
  return {
    ...baseCommand(),
    intent: {
      kind: 'obs.sceneItem.setVisible',
      target: 'obs',
      payload: {
        sceneName: 'Main',
        sourceName: 'Camera Overlay',
        visible,
      },
    },
  };
}

function filterCommand(enabled: boolean): EffectDispatchCommand {
  return {
    ...baseCommand(),
    intent: {
      kind: 'obs.sourceFilter.setEnabled',
      target: 'obs',
      payload: {
        sourceName: 'Webcam',
        filterName: 'Blur',
        enabled,
      },
    },
  };
}

function resetCommand(): EffectDispatchCommand {
  return {
    ...baseCommand(),
    intent: {
      kind: 'obs.reset',
      target: 'obs',
      payload: {},
    },
  };
}
