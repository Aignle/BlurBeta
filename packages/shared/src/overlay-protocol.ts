export const OVERLAY_PROTOCOL_VERSION = 1 as const;

export type OverlayMessageEnvelope<TType extends string = string, TPayload = unknown> = {
  protocolVersion: typeof OVERLAY_PROTOCOL_VERSION;
  type: TType;
  sentAt: string;
  correlationId?: string;
  payload: TPayload;
};

export type OverlayCurseState = {
  curseId: string;
  label: string;
  durationMs: number;
  updatedAt: string;
};

export type OverlaySnapshotState = {
  currentCurse: OverlayCurseState | null;
  updatedAt: string;
};

export type OverlayHelloMessage = OverlayMessageEnvelope<
  'overlay.hello',
  {
    connectorId: string;
    heartbeatIntervalMs: number;
    clientTimeoutMs: number;
    supportedEffectKinds: readonly ['overlay.curse.show', 'overlay.clear'];
  }
>;

export type OverlaySnapshotMessage = OverlayMessageEnvelope<
  'overlay.snapshot',
  {
    state: OverlaySnapshotState;
  }
>;

export type OverlayCurseShowMessage = OverlayMessageEnvelope<
  'overlay.curse.show',
  OverlayCurseState
>;

export type OverlayClearMessage = OverlayMessageEnvelope<
  'overlay.clear',
  {
    clearedAt: string;
  }
>;

export type OverlayPingMessage = OverlayMessageEnvelope<
  'overlay.ping',
  {
    pingId: string;
    timeoutMs: number;
  }
>;

export type OverlayTestMessage = OverlayMessageEnvelope<
  'overlay.test',
  {
    clientId: string;
    message: string;
  }
>;

export type OverlayErrorMessage = OverlayMessageEnvelope<
  'overlay.error',
  {
    message: string;
    receivedType?: string;
  }
>;

export type OverlayServerMessage =
  | OverlayHelloMessage
  | OverlaySnapshotMessage
  | OverlayCurseShowMessage
  | OverlayClearMessage
  | OverlayPingMessage
  | OverlayTestMessage
  | OverlayErrorMessage;

export type OverlayClientHelloMessage = OverlayMessageEnvelope<
  'overlay.client.hello',
  {
    clientName?: string;
    clientVersion?: string;
    capabilities?: string[];
  }
>;

export type OverlayPongMessage = OverlayMessageEnvelope<
  'overlay.pong',
  {
    pingId?: string;
  }
>;

export type OverlayClientReadyMessage = OverlayMessageEnvelope<
  'overlay.client.ready',
  {
    ready?: boolean;
  }
>;

export type OverlayClientMessage =
  | OverlayClientHelloMessage
  | OverlayPongMessage
  | OverlayClientReadyMessage;

export type OverlayWireMessage = OverlayServerMessage | OverlayClientMessage;

const CLIENT_MESSAGE_TYPES = new Set<string>([
  'overlay.client.hello',
  'overlay.pong',
  'overlay.client.ready',
]);

export function createOverlayMessage<TType extends string, TPayload>(
  type: TType,
  payload: TPayload,
  opts?: {
    correlationId?: string;
    sentAt?: string;
  }
): OverlayMessageEnvelope<TType, TPayload> {
  return {
    protocolVersion: OVERLAY_PROTOCOL_VERSION,
    type,
    sentAt: opts?.sentAt ?? new Date().toISOString(),
    ...(opts?.correlationId ? { correlationId: opts.correlationId } : {}),
    payload,
  };
}

export function encodeOverlayMessage(message: OverlayWireMessage): string {
  return `${JSON.stringify(message)}\n`;
}

export function createEmptyOverlaySnapshot(
  sentAt = new Date().toISOString()
): OverlaySnapshotState {
  return {
    currentCurse: null,
    updatedAt: sentAt,
  };
}

export function parseOverlayClientMessage(
  raw: string
):
  | { ok: true; message: OverlayClientMessage }
  | { ok: false; error: string; receivedType?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      error: `invalid JSON: ${(err as Error).message}`,
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'message must be a JSON object' };
  }

  const candidate = parsed as Partial<OverlayWireMessage>;
  if (candidate.protocolVersion !== OVERLAY_PROTOCOL_VERSION) {
    return {
      ok: false,
      error: `unsupported protocolVersion: ${String(candidate.protocolVersion)}`,
      receivedType: typeof candidate.type === 'string' ? candidate.type : undefined,
    };
  }
  if (typeof candidate.type !== 'string') {
    return { ok: false, error: 'message.type must be a string' };
  }
  if (!CLIENT_MESSAGE_TYPES.has(candidate.type)) {
    return {
      ok: false,
      error: `unsupported client message type: ${candidate.type}`,
      receivedType: candidate.type,
    };
  }
  if (typeof candidate.sentAt !== 'string') {
    return {
      ok: false,
      error: 'message.sentAt must be a string',
      receivedType: candidate.type,
    };
  }
  if (!('payload' in candidate)) {
    return {
      ok: false,
      error: 'message.payload is required',
      receivedType: candidate.type,
    };
  }
  if (candidate.payload == null || typeof candidate.payload !== 'object') {
    return {
      ok: false,
      error: 'message.payload must be an object',
      receivedType: candidate.type,
    };
  }

  return {
    ok: true,
    message: candidate as OverlayClientMessage,
  };
}
