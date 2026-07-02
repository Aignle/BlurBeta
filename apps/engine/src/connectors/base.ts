import type { Connector, ConnectorHealth, ConnectorKind, ConnectorStatus } from '@sie/core';

export abstract class ManagedConnector implements Connector {
  private health: ConnectorHealth;

  protected constructor(
    public readonly id: string,
    public readonly kind: ConnectorKind,
    private readonly onHealthChange?: (health: ConnectorHealth) => void
  ) {
    this.health = {
      connectorId: id,
      status: 'stopped',
      since: new Date().toISOString(),
    };
  }

  abstract start(): Promise<void>;

  abstract stop(): Promise<void>;

  getHealth(): ConnectorHealth {
    return this.health;
  }

  protected setHealth(
    status: ConnectorStatus,
    message?: string,
    details?: Record<string, unknown>
  ): void {
    this.health = {
      connectorId: this.id,
      status,
      since: new Date().toISOString(),
      ...(message ? { message } : {}),
      ...(details ? { details } : {}),
    };
    this.onHealthChange?.(this.health);
  }
}
