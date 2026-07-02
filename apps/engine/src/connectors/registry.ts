import type {
  Connector,
  ConnectorHealth,
  Logger,
  OutputConnector,
  RuntimeStateStore,
} from '@sie/core';
import {
  createEngineEvent,
  eventSource,
  type EffectDispatchCommand,
  type EffectExecutionResult,
  type EffectTarget,
  type EngineEvent,
} from '@sie/shared';

export class EngineConnectorRegistry {
  private readonly connectors: Connector[] = [];
  private readonly outputs: Partial<
    Record<EffectTarget, OutputConnector<EffectDispatchCommand, EffectExecutionResult>>
  > = {};
  private readonly lastSignatures = new Map<string, string>();

  constructor(
    private readonly opts: {
      logger: Logger;
      runtime: RuntimeStateStore;
      emitEvent: (event: EngineEvent) => void | Promise<void>;
    }
  ) {}

  register(connector: Connector, target?: EffectTarget): void {
    this.connectors.push(connector);
    if (target) {
      this.outputs[target] =
        connector as OutputConnector<EffectDispatchCommand, EffectExecutionResult>;
    }
    this.noteHealth(connector.getHealth());
  }

  handleHealthChange = (health: ConnectorHealth): void => {
    this.noteHealth(health);
  };

  getOutputConnectors(): Partial<
    Record<EffectTarget, OutputConnector<EffectDispatchCommand, EffectExecutionResult>>
  > {
    return { ...this.outputs };
  }

  getHealth(): ConnectorHealth[] {
    return this.connectors.map((connector) => connector.getHealth());
  }

  async startAll(): Promise<void> {
    for (const connector of this.connectors) {
      await connector.start();
      this.noteHealth(connector.getHealth());
    }
  }

  async stopAll(): Promise<void> {
    for (const connector of [...this.connectors].reverse()) {
      await connector.stop();
      this.noteHealth(connector.getHealth());
    }
  }

  private noteHealth(health: ConnectorHealth): void {
    const signature = JSON.stringify({
      status: health.status,
      message: health.message ?? null,
      details: health.details ?? null,
    });
    if (this.lastSignatures.get(health.connectorId) === signature) return;
    this.lastSignatures.set(health.connectorId, signature);
    this.opts.runtime.recordConnectorHealthTransition(health);
    void this.opts.emitEvent(
      createEngineEvent({
        type: 'connector.status',
        source: eventSource('connector', health.connectorId),
        correlationId: `connector:${health.connectorId}`,
        connectorId: health.connectorId,
        payload: {
          status: health.status,
          message: health.message,
          details: health.details,
        },
      })
    );
  }
}
