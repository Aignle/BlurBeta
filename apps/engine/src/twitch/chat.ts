/**
 * Twitch chat adapter built on tmi.js. Translates raw IRC events into the
 * normalized `ChatMessage` type and emits them on the EventBus. Also pumps
 * messages through the CommandRegistry.
 *
 * Subscriber + mod detection comes from userstate badges/flags. tmi.js exposes:
 *   - tags['subscriber']  — '0' or '1' (or sub badge tier)
 *   - tags.mod
 *   - tags.badges?.broadcaster === '1'
 */

import tmi from 'tmi.js';
import type {
  CommandRegistry,
  EventBus,
  Logger,
} from '@sie/core';
import type { ChatMessage } from '@sie/shared';

export interface TwitchConfig {
  channel: string;
  botUsername: string;
  botOauth: string;
  enabled: boolean;
  commandRateLimit: {
    windowSeconds: number;
    maxCommandsPerWindow: number;
  };
}

export interface TwitchAdapter {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Send a chat message. No-op if Twitch is disabled. */
  reply(text: string): Promise<void>;
}

export function createTwitchAdapter(opts: {
  cfg: TwitchConfig;
  commands: CommandRegistry;
  events: EventBus;
  logger: Logger;
  /** Called once per ChatMessage so the engine can persist user + detect first-message-of-stream. */
  onMessage: (msg: ChatMessage) => Promise<void>;
}): TwitchAdapter {
  if (!opts.cfg.enabled) {
    opts.logger.warn('Twitch disabled (no TWITCH_* env vars). Engine will run without chat.');
    return {
      start: async () => {},
      stop: async () => {},
      reply: async () => {},
    };
  }

  const client = new tmi.Client({
    options: { debug: false, skipUpdatingEmotesets: true },
    connection: { reconnect: true, secure: true },
    identity: { username: opts.cfg.botUsername, password: opts.cfg.botOauth },
    channels: [opts.cfg.channel],
  });

  client.on('connected', () => opts.logger.info({ channel: opts.cfg.channel }, 'twitch connected'));
  client.on('disconnected', (reason) => opts.logger.warn({ reason }, 'twitch disconnected'));
  const userTokens = new Map<string, { tokens: number; windowStartedAt: number }>();

  client.on('message', async (channel, userstate, text, self) => {
    if (self) return;
    const msg = normalize(channel, userstate, text);

    try {
      await opts.onMessage(msg);
    } catch (err) {
      opts.logger.error({ err }, 'onMessage hook threw');
    }

    await opts.events.emit('chat.message', msg);

    const matched = opts.commands.match(text);
    if (!matched) return;
    if (!consumeRateLimit(opts.cfg.commandRateLimit, userTokens, msg.user.login, msg.receivedAt)) {
      opts.logger.warn({ user: msg.user.login, cmd: matched.def.trigger }, 'command rate-limited');
      return;
    }

    if (!opts.commands.hasPermission(matched.def, msg)) {
      // Stay quiet on perm errors — too noisy in chat. Log instead.
      opts.logger.debug(
        { user: msg.user.login, cmd: matched.def.trigger, sub: matched.def.subcommand },
        'permission denied'
      );
      return;
    }

    try {
      await matched.def.handler({
        msg,
        rawArgs: matched.rawArgs,
        reply: (t: string) => client.say(channel, t).then(() => undefined),
        logger: opts.logger.child({ module: matched.def.module }),
      });
    } catch (err) {
      opts.logger.error({ err, cmd: matched.def.trigger }, 'command handler threw');
    }
  });

  return {
    async start() {
      await client.connect();
    },
    async stop() {
      await client.disconnect();
    },
    async reply(text: string) {
      await client.say(opts.cfg.channel, text);
    },
  };
}

function consumeRateLimit(
  cfg: { windowSeconds: number; maxCommandsPerWindow: number },
  state: Map<string, { tokens: number; windowStartedAt: number }>,
  user: string,
  now: number
): boolean {
  const current = state.get(user);
  if (!current || now - current.windowStartedAt >= cfg.windowSeconds) {
    state.set(user, { tokens: cfg.maxCommandsPerWindow - 1, windowStartedAt: now });
    return true;
  }
  if (current.tokens <= 0) return false;
  current.tokens -= 1;
  state.set(user, current);
  return true;
}

function normalize(channel: string, userstate: tmi.ChatUserstate, text: string): ChatMessage {
  const login = (userstate['username'] ?? '').toLowerCase();
  const isBroadcaster = userstate.badges?.broadcaster === '1';
  const isSubscriber =
    userstate.subscriber === true ||
    !!userstate.badges?.subscriber ||
    !!userstate.badges?.founder;
  const isMod = userstate.mod === true || isBroadcaster;
  return {
    channel: channel.replace(/^#/, ''),
    user: {
      id: userstate['user-id'] as string | undefined,
      login,
      displayName: userstate['display-name'] as string | undefined,
      isSubscriber,
      isMod,
      isBroadcaster,
    },
    text,
    raw: userstate,
    receivedAt: Math.floor(Date.now() / 1000),
  };
}
