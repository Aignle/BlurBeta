import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { getLogger } from '@sie/core';
import {
  encodeSerialMessage,
  eventSource,
  type EffectDispatchCommand,
  type SerialEngineMessage,
} from '@sie/shared';
import {
  SerialOutputConnector,
  type SerialConnectorConfig,
  type SerialPortLike,
} from './index.js';

class FakeSerialPort extends EventEmitter implements SerialPortLike {
  isOpen = false;
  openCount = 0;
  closeCount = 0;
  readonly writes: SerialEngineMessage[] = [];
  openError: Error | null = null;
  writeHandler: (message: SerialEngineMessage) => void = () => {};

  open(callback?: (err: Error | null) => void): void {
    this.openCount += 1;
    if (this.openError) {
      callback?.(this.openError);
      return;
    }
    this.isOpen = true;
    callback?.(null);
    this.emit('open');
  }

  close(callback?: (err: Error | null) => void): void {
    this.closeCount += 1;
    this.isOpen = false;
    callback?.(null);
    this.emit('close');
  }

  write(
    data: string | Buffer,
    callback?: (err: Error | null | undefined) => void
  ): boolean {
    const lines = String(data)
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    for (const line of lines) {
      const parsed = JSON.parse(line) as SerialEngineMessage;
      this.writes.push(parsed);
      this.writeHandler(parsed);
    }
    callback?.(null);
    return true;
  }

  drain(callback?: (err: Error | null) => void): void {
    callback?.(null);
  }
}

describe('SerialOutputConnector', () => {
  const connectors: SerialOutputConnector[] = [];

  afterEach(async () => {
    await Promise.allSettled(connectors.splice(0).map((connector) => connector.stop()));
  });

  it('returns dry_run for serial.command in dry-run mode', async () => {
    const port = new FakeSerialPort();
    const connector = createConnector(port, { dryRun: true }, connectors);
    await connector.start();

    const result = await connector.execute(commandEffect());

    expect(result.status).toBe('dry_run');
  });

  it('returns dry_run for serial.reset in dry-run mode', async () => {
    const port = new FakeSerialPort();
    const connector = createConnector(port, { dryRun: true }, connectors);
    await connector.start();

    const result = await connector.execute(resetEffect());

    expect(result.status).toBe('dry_run');
  });

  it('opens the live port and marks the connector healthy after handshake', async () => {
    const port = readyPort();
    const connector = createConnector(port, {}, connectors);

    await connector.start();

    expect(port.openCount).toBe(1);
    expect(port.writes.map((message) => message.type)).toEqual(['HELLO', 'PING']);
    expect(connector.getHealth().status).toBe('healthy');
    expect(connector.getHealth().details?.deviceId).toBe('teensy-main');
  });

  it('marks the connector degraded when handshake fails', async () => {
    const port = new FakeSerialPort();
    const connector = createConnector(
      port,
      {
        commandTimeoutMs: 25,
        reconnectBaseDelayMs: 1000,
        reconnectMaxDelayMs: 1000,
      },
      connectors
    );

    await connector.start();

    expect(['failed', 'degraded']).toContain(connector.getHealth().status);
    expect(String(connector.getHealth().details?.lastErrorMessage)).toContain('timed out');
  });

  it('writes serial.command with a command ID and returns completed on ACK', async () => {
    const port = readyPort();
    const connector = createConnector(port, {}, connectors);
    await connector.start();

    const result = await connector.execute(
      commandEffect({
        command: 'spray',
        args: { durationMs: 250 },
      })
    );

    expect(result.status).toBe('completed');
    const cmdWrite = port.writes.find((message) => message.type === 'CMD');
    expect(cmdWrite?.commandId).toBeTruthy();
    expect(cmdWrite?.command).toBe('spray');
    expect(cmdWrite?.args).toEqual({ durationMs: 250 });
  });

  it('returns failed on matching ERR', async () => {
    const port = readyPort((message, emitLine) => {
      if (message.type === 'CMD') {
        emitLine({
          type: 'ERR',
          protocolVersion: 1,
          commandId: message.commandId,
          reason: 'unknown_command',
          deviceId: 'teensy-main',
          sentAt: new Date().toISOString(),
        });
        return true;
      }
    });
    const connector = createConnector(port, {}, connectors);
    await connector.start();

    const result = await connector.execute(commandEffect());

    expect(result.status).toBe('failed');
    expect(result.message).toContain('unknown_command');
  });

  it('returns timed_out on command timeout', async () => {
    const port = readyPort((message) => {
      if (message.type === 'CMD') {
        return true;
      }
    });
    const connector = createConnector(
      port,
      {
        commandTimeoutMs: 25,
        reconnectBaseDelayMs: 1000,
        reconnectMaxDelayMs: 1000,
      },
      connectors
    );
    await connector.start();

    const result = await connector.execute(commandEffect());

    expect(result.status).toBe('timed_out');
  });

  it('fails fast when disconnected', async () => {
    const port = readyPort();
    const connector = createConnector(port, {}, connectors);
    await connector.start();
    port.emit('close');

    const result = await connector.execute(commandEffect());

    expect(result.status).toBe('failed');
    expect(result.message).toContain('not connected and ready');
  });

  it('does not crash on malformed serial lines', async () => {
    const port = readyPort();
    const connector = createConnector(port, {}, connectors);
    await connector.start();

    port.emit('data', Buffer.from('not-json\n', 'utf8'));
    const result = await connector.execute(commandEffect());

    expect(result.status).toBe('completed');
  });

  it('fails fast when the queue is full', async () => {
    const port = readyPort((message) => {
      if (message.type === 'CMD') {
        return true;
      }
    });
    const connector = createConnector(
      port,
      {
        commandTimeoutMs: 200,
        queueMaxDepth: 1,
      },
      connectors
    );
    await connector.start();

    const firstPromise = connector.execute(commandEffect({ command: 'hold' }));
    await sleep(10);
    const secondResult = await connector.execute(commandEffect({ command: 'second' }));
    const firstResult = await firstPromise;

    expect(secondResult.status).toBe('failed');
    expect(secondResult.message).toContain('queue is full');
    expect(firstResult.status).toBe('timed_out');
  });

  it('closes the port on stop', async () => {
    const port = readyPort();
    const connector = createConnector(port, {}, connectors);
    await connector.start();

    await connector.stop();

    expect(port.closeCount).toBeGreaterThan(0);
  });

  it('reports queue depth, pending command count, device ID, and last ACK in health details', async () => {
    const port = readyPort();
    const connector = createConnector(port, {}, connectors);
    await connector.start();

    const result = await connector.execute(commandEffect());
    const health = connector.getHealth();

    expect(result.status).toBe('completed');
    expect(health.details?.deviceId).toBe('teensy-main');
    expect(health.details?.queueDepth).toBe(0);
    expect(health.details?.pendingCommandCount).toBe(0);
    expect(health.details?.lastAckAt).toBeTruthy();
  });

  it('completes serial.reset on ACK', async () => {
    const port = readyPort();
    const connector = createConnector(port, {}, connectors);
    await connector.start();

    const result = await connector.execute(resetEffect());

    expect(result.status).toBe('completed');
    expect(port.writes.some((message) => message.type === 'RESET')).toBe(true);
  });
});

function createConnector(
  port: FakeSerialPort,
  overrides: Partial<SerialConnectorConfig>,
  connectors: SerialOutputConnector[]
): SerialOutputConnector {
  const connector = new SerialOutputConnector(
    {
      enabled: true,
      dryRun: false,
      port: 'COM3',
      baudRate: 115200,
      protocolVersion: 1,
      commandTimeoutMs: 100,
      reconnectBaseDelayMs: 250,
      reconnectMaxDelayMs: 1000,
      queueMaxDepth: 10,
      safeStartupReset: false,
      audienceCertified: false,
      ...overrides,
    },
    undefined,
    {
      logger: getLogger(),
      createPort: () => port,
      commandIdFactory: createCommandIdFactory(),
    }
  );
  connectors.push(connector);
  return connector;
}

function createCommandIdFactory(): () => string {
  let counter = 0;
  return () => `cmd_${++counter}`;
}

function readyPort(
  extraHandler?: (
    message: SerialEngineMessage,
    emitLine: (payload: Record<string, unknown>) => void
  ) => boolean | void
): FakeSerialPort {
  const port = new FakeSerialPort();
  port.writeHandler = (message) => {
    const emitLine = (payload: Record<string, unknown>) => {
      port.emit('data', Buffer.from(`${JSON.stringify(payload)}\n`, 'utf8'));
    };
    if (message.type === 'HELLO') {
      emitLine({
        type: 'READY',
        protocolVersion: 1,
        deviceId: 'teensy-main',
        supportedCommands: ['RESET', 'PING', 'CMD'],
        sentAt: new Date().toISOString(),
      });
      return;
    }
    if (message.type === 'PING') {
      emitLine({
        type: 'PONG',
        protocolVersion: 1,
        pingId: message.pingId,
        deviceId: 'teensy-main',
        sentAt: new Date().toISOString(),
      });
      return;
    }
    if (extraHandler) {
      const handled = extraHandler(message, emitLine);
      if (handled) return;
    }
    if (message.type === 'CMD' || message.type === 'RESET') {
      emitLine({
        type: 'ACK',
        protocolVersion: 1,
        commandId: message.commandId,
        deviceId: 'teensy-main',
        sentAt: new Date().toISOString(),
      });
    }
  };
  return port;
}

function baseEffect(): Omit<EffectDispatchCommand, 'intent'> {
  return {
    effectId: 'effect-1',
    requestedAt: new Date().toISOString(),
    correlationId: 'corr-1',
    causationId: 'cause-1',
    source: eventSource('operator', 'serial.test'),
    moduleId: 'engine',
    dryRun: false,
  };
}

function commandEffect(
  payload?: Partial<{
    command: string;
    args: Record<string, unknown>;
  }>
): EffectDispatchCommand {
  return {
    ...baseEffect(),
    intent: {
      kind: 'serial.command',
      target: 'arduino',
      payload: {
        command: payload?.command ?? 'spray',
        ...(payload?.args ? { args: payload.args } : {}),
      },
    },
  };
}

function resetEffect(): EffectDispatchCommand {
  return {
    ...baseEffect(),
    intent: {
      kind: 'serial.reset',
      target: 'arduino',
      payload: {},
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
