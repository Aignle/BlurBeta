import type { EffectDispatchCommand, EffectExecutionResult } from '@sie/shared';

export type ConnectorKind = 'input' | 'output';

export type ConnectorStatus =
  | 'starting'
  | 'healthy'
  | 'degraded'
  | 'disconnected'
  | 'failed'
  | 'stopped';

export type ConnectorHealth = {
  connectorId: string;
  status: ConnectorStatus;
  since: string;
  message?: string;
  details?: Record<string, unknown>;
};

export interface Connector {
  id: string;
  kind: ConnectorKind;
  start(): Promise<void>;
  stop(): Promise<void>;
  getHealth(): ConnectorHealth;
}

export interface InputConnector extends Connector {
  kind: 'input';
}

export interface OutputConnector<
  TCommand = EffectDispatchCommand,
  TResult = EffectExecutionResult,
> extends Connector {
  kind: 'output';
  execute(command: TCommand): Promise<TResult>;
}

export function isDispatchableConnectorStatus(status: ConnectorStatus): boolean {
  return status === 'healthy' || status === 'degraded';
}
