import type { ChatMessage } from '@sie/shared';
import type { Logger } from './logger.js';

export type CommandPermission =
  | 'everyone'
  | 'subscriber'
  | 'mod'           // mod or broadcaster
  | 'broadcaster';

export interface CommandHandlerArgs {
  /** The full chat message. */
  msg: ChatMessage;
  /** Args after the command name, raw string. */
  rawArgs: string;
  /** Convenience: send a chat reply. */
  reply: (text: string) => Promise<void> | void;
  /** Module-scoped logger. */
  logger: Logger;
}

export interface CommandDefinition {
  /** "!walkon" — the prefix. */
  trigger: string;
  /** "nominate", "vote yes", undefined for the default. */
  subcommand?: string | string[];
  permission: CommandPermission;
  /** Short human description for help text. */
  description: string;
  /** Owning module id, for logging + future help-by-module. */
  module: string;
  handler: (args: CommandHandlerArgs) => Promise<void> | void;
}

/**
 * Holds command definitions and dispatches incoming chat messages.
 * Matching strategy: exact "!trigger subcommand" match wins; falls back to
 * "!trigger" with no subcommand.
 */
export class CommandRegistry {
  private commands: CommandDefinition[] = [];

  constructor(private readonly logger: Logger) {}

  register(def: CommandDefinition): void {
    this.commands.push(def);
    this.logger.debug(
      { module: def.module, trigger: def.trigger, sub: def.subcommand },
      'registered command'
    );
  }

  list(): readonly CommandDefinition[] {
    return this.commands;
  }

  /**
   * Returns the matched definition or null if the message isn't a known command.
   * Pure — does not invoke the handler.
   */
  match(text: string): { def: CommandDefinition; rawArgs: string } | null {
    if (!text.startsWith('!')) return null;
    const tokens = text.split(/\s+/);
    const trigger = tokens[0]!.toLowerCase();
    // First, try matching trigger + subcommand (longest first).
    const candidates = this.commands.filter(
      (c) => c.trigger.toLowerCase() === trigger
    );
    if (candidates.length === 0) return null;

    // Subcommands can be one or two tokens (e.g. "vote yes"). Try 2 then 1.
    for (const k of [2, 1]) {
      const sub = tokens.slice(1, 1 + k).join(' ').toLowerCase();
      if (!sub) continue;
      const match = candidates.find((c) =>
        Array.isArray(c.subcommand)
          ? c.subcommand.map((s) => s.toLowerCase()).includes(sub)
          : c.subcommand?.toLowerCase() === sub
      );
      if (match) {
        const rawArgs = tokens.slice(1 + k).join(' ');
        return { def: match, rawArgs };
      }
    }
    // Then plain trigger.
    const plain = candidates.find((c) => !c.subcommand);
    if (plain) {
      const rawArgs = tokens.slice(1).join(' ');
      return { def: plain, rawArgs };
    }
    return null;
  }

  hasPermission(def: CommandDefinition, msg: ChatMessage): boolean {
    switch (def.permission) {
      case 'everyone':
        return true;
      case 'subscriber':
        return (
          msg.user.isSubscriber || msg.user.isMod || msg.user.isBroadcaster
        );
      case 'mod':
        return msg.user.isMod || msg.user.isBroadcaster;
      case 'broadcaster':
        return msg.user.isBroadcaster;
    }
  }
}
