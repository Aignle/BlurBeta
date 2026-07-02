import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { getLogger, type ConnectorHealth } from '@sie/core';
import {
  createOverlayMessage,
  encodeOverlayMessage,
  eventSource,
  type EffectDispatchCommand,
  type OverlayWireMessage,
} from '@sie/shared';
import {
  OverlayTcpOutputConnector,
  type OverlayTcpConnectorConfig,
} from './index.js';

describe('OverlayTcpOutputConnector', () => {
  const connectors: OverlayTcpOutputConnector[] = [];
  const clients: OverlayTestClient[] = [];

  afterEach(async () => {
    await Promise.allSettled(clients.splice(0).map((client) => client.close()));
    await Promise.allSettled(connectors.splice(0).map((connector) => connector.stop()));
  });

  it('returns dry_run for overlay.curse.show in dry-run mode', async () => {
    const connector = createConnector({ dryRun: true }, connectors);
    await connector.start();

    const result = await connector.execute(showCommand());

    expect(result.status).toBe('dry_run');
  });

  it('returns dry_run for overlay.clear in dry-run mode', async () => {
    const connector = createConnector({ dryRun: true }, connectors);
    await connector.start();

    const result = await connector.execute(clearCommand());

    expect(result.status).toBe('dry_run');
  });

  it('starts a live listener', async () => {
    const connector = createConnector({}, connectors);
    await connector.start();

    const health = connector.getHealth();
    expect(health.status).toBe('healthy');
    expect(health.details?.listenerRunning).toBe(true);
    expect(typeof health.details?.listeningPort).toBe('number');
  });

  it('sends overlay.hello and overlay.snapshot to new clients', async () => {
    const connector = createConnector({}, connectors);
    await connector.start();
    const client = await connectClient(connector, clients);

    const hello = await client.waitFor('overlay.hello');
    const snapshot = await client.waitFor('overlay.snapshot');

    expect(hello.payload.connectorId).toBe('overlay-tcp');
    expect(snapshot.payload.state.currentCurse).toBeNull();
  });

  it('broadcasts overlay.curse.show to connected clients', async () => {
    const connector = createConnector({}, connectors);
    await connector.start();
    const client = await connectClient(connector, clients);
    await client.waitFor('overlay.snapshot');

    const result = await connector.execute(
      showCommand({
        curseId: 'fog-1',
        label: 'Fog',
        durationMs: 12000,
      })
    );

    const message = await client.waitFor('overlay.curse.show');
    expect(result.status).toBe('completed');
    expect(message.payload.curseId).toBe('fog-1');
    expect(message.payload.label).toBe('Fog');
  });

  it('clears overlay snapshot and broadcasts overlay.clear', async () => {
    const connector = createConnector({}, connectors);
    await connector.start();
    const client = await connectClient(connector, clients);
    await client.waitFor('overlay.snapshot');
    await connector.execute(showCommand());
    await client.waitFor('overlay.curse.show');

    const result = await connector.execute(clearCommand());
    const message = await client.waitFor('overlay.clear');

    expect(result.status).toBe('completed');
    expect(message.type).toBe('overlay.clear');
    expect((connector.getHealth().details?.snapshotState as any)?.currentCurse).toBeNull();
  });

  it('sends the latest snapshot to late clients', async () => {
    const connector = createConnector({}, connectors);
    await connector.start();
    const result = await connector.execute(
      showCommand({
        curseId: 'late-curse',
        label: 'Late Join',
        durationMs: 9000,
      })
    );
    expect(result.status).toBe('completed');

    const client = await connectClient(connector, clients);
    const snapshot = await client.waitFor('overlay.snapshot');

    expect(snapshot.payload.state.currentCurse?.curseId).toBe('late-curse');
  });

  it('does not crash on malformed client messages', async () => {
    const connector = createConnector({}, connectors);
    await connector.start();
    const client = await connectClient(connector, clients, { autoHello: false });
    await client.waitFor('overlay.snapshot');

    client.sendRaw('not-json\n');

    const errorMessage = await client.waitFor('overlay.error');
    expect(errorMessage.payload.message).toContain('invalid JSON');
    expect(connector.getHealth().status).toBe('healthy');
  });

  it('removes disconnected clients from the registry', async () => {
    const connector = createConnector({}, connectors);
    await connector.start();
    const client = await connectClient(connector, clients);
    await client.waitFor('overlay.snapshot');
    expect(connector.getHealth().details?.connectedClients).toBe(1);

    await client.close();
    await waitFor(() => connector.getHealth().details?.connectedClients === 0);

    expect(connector.getHealth().details?.connectedClients).toBe(0);
  });

  it('times out inactive clients via heartbeat', async () => {
    const connector = createConnector(
      {
        heartbeatIntervalMs: 20,
        clientTimeoutMs: 60,
      },
      connectors
    );
    await connector.start();
    const client = await connectClient(connector, clients, {
      autoRespondToPing: false,
    });
    await client.waitFor('overlay.snapshot');

    await waitFor(() => connector.getHealth().details?.connectedClients === 0, 1000);

    expect(connector.getHealth().details?.connectedClients).toBe(0);
  });

  it('reports connected client count in health details', async () => {
    const connector = createConnector({}, connectors);
    await connector.start();
    const clientA = await connectClient(connector, clients);
    const clientB = await connectClient(connector, clients);
    await clientA.waitFor('overlay.snapshot');
    await clientB.waitFor('overlay.snapshot');

    expect(connector.getHealth().details?.connectedClients).toBe(2);
  });

  it('sends a targeted overlay.test message when a client becomes ready', async () => {
    const connector = createConnector({}, connectors);
    await connector.start();
    const client = await connectClient(connector, clients);
    await client.waitFor('overlay.snapshot');

    client.send(
      createOverlayMessage('overlay.client.ready', {
        ready: true,
      })
    );

    const testMessage = await client.waitFor('overlay.test');
    expect(testMessage.payload.clientId).toBeTruthy();
    expect(testMessage.payload.message).toContain('ready acknowledged');
  });
});

function createConnector(
  overrides: Partial<OverlayTcpConnectorConfig>,
  connectors: OverlayTcpOutputConnector[]
): OverlayTcpOutputConnector {
  const healthTransitions: ConnectorHealth[] = [];
  const connector = new OverlayTcpOutputConnector(
    {
      enabled: true,
      dryRun: false,
      host: '127.0.0.1',
      port: 0,
      heartbeatIntervalMs: 100,
      clientTimeoutMs: 500,
      ...overrides,
    },
    (health) => {
      healthTransitions.push(health);
    },
    {
      logger: getLogger(),
    }
  );
  connectors.push(connector);
  return connector;
}

async function connectClient(
  connector: OverlayTcpOutputConnector,
  clients: OverlayTestClient[],
  opts?: {
    autoRespondToPing?: boolean;
    autoHello?: boolean;
  }
): Promise<OverlayTestClient> {
  const port = connector.getHealth().details?.listeningPort;
  if (typeof port !== 'number') {
    throw new Error('overlay connector did not expose a listening port');
  }
  const client = await OverlayTestClient.connect(port, {
    autoRespondToPing: opts?.autoRespondToPing ?? true,
  });
  clients.push(client);
  if (opts?.autoHello !== false) {
    client.send(
      createOverlayMessage('overlay.client.hello', {
        clientName: 'vitest-overlay-client',
        clientVersion: '1.0.0-test',
      })
    );
  }
  return client;
}

function baseCommand(): Omit<EffectDispatchCommand, 'intent'> {
  return {
    effectId: 'effect-1',
    requestedAt: new Date().toISOString(),
    correlationId: 'corr-1',
    causationId: 'cause-1',
    source: eventSource('operator', 'overlay.test'),
    moduleId: 'engine',
    dryRun: false,
  };
}

function showCommand(
  payload?: Partial<{
    curseId: string;
    label: string;
    durationMs: number;
  }>
): EffectDispatchCommand {
  return {
    ...baseCommand(),
    intent: {
      kind: 'overlay.curse.show',
      target: 'overlay',
      payload: {
        curseId: payload?.curseId ?? 'curse-1',
        label: payload?.label ?? 'Test Curse',
        durationMs: payload?.durationMs ?? 15000,
      },
    },
  };
}

function clearCommand(): EffectDispatchCommand {
  return {
    ...baseCommand(),
    intent: {
      kind: 'overlay.clear',
      target: 'overlay',
      payload: {},
    },
  };
}

class OverlayTestClient {
  private buffer = '';
  private readonly messages: OverlayWireMessage[] = [];
  private readonly socket: net.Socket;

  private constructor(
    socket: net.Socket,
    private readonly opts: {
      autoRespondToPing: boolean;
    }
  ) {
    this.socket = socket;
    this.socket.setEncoding('utf8');
    this.socket.on('data', (chunk: string | Buffer) => {
      this.handleData(String(chunk));
    });
  }

  static async connect(
    port: number,
    opts: {
      autoRespondToPing: boolean;
    }
  ): Promise<OverlayTestClient> {
    const socket = net.createConnection({
      host: '127.0.0.1',
      port,
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('error', reject);
    });
    return new OverlayTestClient(socket, opts);
  }

  send(message: OverlayWireMessage): void {
    this.socket.write(encodeOverlayMessage(message));
  }

  sendRaw(raw: string): void {
    this.socket.write(raw);
  }

  async waitFor<TType extends OverlayWireMessage['type']>(
    type: TType,
    timeoutMs = 1000
  ): Promise<Extract<OverlayWireMessage, { type: TType }>> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const match = this.messages.find((message) => message.type === type);
      if (match) {
        return match as Extract<OverlayWireMessage, { type: TType }>;
      }
      await sleep(10);
    }
    throw new Error(`timed out waiting for ${type}`);
  }

  async close(): Promise<void> {
    if (this.socket.destroyed) return;
    await new Promise<void>((resolve) => {
      this.socket.once('close', () => resolve());
      this.socket.end();
      setTimeout(() => {
        if (!this.socket.destroyed) {
          this.socket.destroy();
        }
      }, 50);
    });
  }

  private handleData(chunk: string): void {
    this.buffer += chunk;
    while (true) {
      const newlineIndex = this.buffer.indexOf('\n');
      if (newlineIndex === -1) break;
      const raw = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (!raw) continue;
      const message = JSON.parse(raw) as OverlayWireMessage;
      this.messages.push(message);
      if (
        this.opts.autoRespondToPing &&
        message.type === 'overlay.ping'
      ) {
        this.send(
          createOverlayMessage('overlay.pong', {
            pingId: message.payload.pingId,
          })
        );
      }
    }
  }
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 500
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await sleep(10);
  }
  throw new Error('timed out waiting for predicate');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
