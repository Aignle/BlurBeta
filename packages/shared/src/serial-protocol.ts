export const SERIAL_PROTOCOL_VERSION = 1 as const;

export type SerialMessageEnvelope<TType extends string = string> = {
  type: TType;
  protocolVersion: number;
  sentAt: string;
};

export type SerialHelloMessage = SerialMessageEnvelope<'HELLO'> & {
  deviceId: string;
};

export type SerialCommandMessage = SerialMessageEnvelope<'CMD'> & {
  commandId: string;
  command: string;
  args?: Record<string, unknown>;
};

export type SerialResetMessage = SerialMessageEnvelope<'RESET'> & {
  commandId: string;
};

export type SerialPingMessage = SerialMessageEnvelope<'PING'> & {
  pingId: string;
};

export type SerialReadyMessage = SerialMessageEnvelope<'READY'> & {
  deviceId: string;
  supportedCommands?: string[];
};

export type SerialAckMessage = SerialMessageEnvelope<'ACK'> & {
  commandId: string;
  deviceId?: string;
};

export type SerialErrMessage = SerialMessageEnvelope<'ERR'> & {
  commandId: string;
  reason: string;
  deviceId?: string;
};

export type SerialPongMessage = SerialMessageEnvelope<'PONG'> & {
  pingId: string;
  deviceId?: string;
};

export type SerialEngineMessage =
  | SerialHelloMessage
  | SerialCommandMessage
  | SerialResetMessage
  | SerialPingMessage;

export type SerialDeviceMessage =
  | SerialReadyMessage
  | SerialAckMessage
  | SerialErrMessage
  | SerialPongMessage;

export type SerialWireMessage = SerialEngineMessage | SerialDeviceMessage;

const DEVICE_MESSAGE_TYPES = new Set<string>(['READY', 'ACK', 'ERR', 'PONG']);

export function createSerialHelloMessage(
  deviceId: string,
  opts?: { protocolVersion?: number; sentAt?: string }
): SerialHelloMessage {
  return {
    type: 'HELLO',
    protocolVersion: opts?.protocolVersion ?? SERIAL_PROTOCOL_VERSION,
    deviceId,
    sentAt: opts?.sentAt ?? new Date().toISOString(),
  };
}

export function createSerialCommandMessage(
  commandId: string,
  command: string,
  args?: Record<string, unknown>,
  opts?: { protocolVersion?: number; sentAt?: string }
): SerialCommandMessage {
  return {
    type: 'CMD',
    protocolVersion: opts?.protocolVersion ?? SERIAL_PROTOCOL_VERSION,
    commandId,
    command,
    ...(args ? { args } : {}),
    sentAt: opts?.sentAt ?? new Date().toISOString(),
  };
}

export function createSerialResetMessage(
  commandId: string,
  opts?: { protocolVersion?: number; sentAt?: string }
): SerialResetMessage {
  return {
    type: 'RESET',
    protocolVersion: opts?.protocolVersion ?? SERIAL_PROTOCOL_VERSION,
    commandId,
    sentAt: opts?.sentAt ?? new Date().toISOString(),
  };
}

export function createSerialPingMessage(
  pingId: string,
  opts?: { protocolVersion?: number; sentAt?: string }
): SerialPingMessage {
  return {
    type: 'PING',
    protocolVersion: opts?.protocolVersion ?? SERIAL_PROTOCOL_VERSION,
    pingId,
    sentAt: opts?.sentAt ?? new Date().toISOString(),
  };
}

export function encodeSerialMessage(message: SerialWireMessage): string {
  return `${JSON.stringify(message)}\n`;
}

export function parseSerialDeviceMessage(
  raw: string
):
  | { ok: true; message: SerialDeviceMessage }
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

  const candidate = parsed as Partial<SerialWireMessage>;
  if (typeof candidate.type !== 'string') {
    return { ok: false, error: 'message.type must be a string' };
  }
  if (!DEVICE_MESSAGE_TYPES.has(candidate.type)) {
    return {
      ok: false,
      error: `unsupported device message type: ${candidate.type}`,
      receivedType: candidate.type,
    };
  }
  if (typeof candidate.protocolVersion !== 'number') {
    return {
      ok: false,
      error: 'message.protocolVersion must be a number',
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

  if (candidate.type === 'READY') {
    if (typeof (candidate as Partial<SerialReadyMessage>).deviceId !== 'string') {
      return {
        ok: false,
        error: 'READY.deviceId must be a string',
        receivedType: candidate.type,
      };
    }
  } else if (candidate.type === 'PONG') {
    if (typeof (candidate as Partial<SerialPongMessage>).pingId !== 'string') {
      return {
        ok: false,
        error: 'PONG.pingId must be a string',
        receivedType: candidate.type,
      };
    }
  } else {
    if (typeof (candidate as Partial<SerialAckMessage>).commandId !== 'string') {
      return {
        ok: false,
        error: `${candidate.type}.commandId must be a string`,
        receivedType: candidate.type,
      };
    }
    if (
      candidate.type === 'ERR' &&
      typeof (candidate as Partial<SerialErrMessage>).reason !== 'string'
    ) {
      return {
        ok: false,
        error: 'ERR.reason must be a string',
        receivedType: candidate.type,
      };
    }
  }

  return {
    ok: true,
    message: candidate as SerialDeviceMessage,
  };
}
