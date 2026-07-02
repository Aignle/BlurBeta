/**
 * Chat command handlers for the walk-on module.
 *
 * Command surface:
 *   subscriber:
 *     !walkon nominate @user | Title - Artist | url | 0:43-0:53 | reason
 *     !walkon vote @user yes
 *     !walkon vote @user no
 *     !walkon status @user
 *     !walkon pending
 *   mod:
 *     !walkon ready @user filename.mp3
 *     !walkon reject @user reason...
 *     !walkon timestamp @user 0:45-0:55
 *     !walkon disable @user
 *     !walkon resetplayed @user
 *     !walkon test @user
 *     !stream start
 *     !stream end
 */

import type { ModuleContext, CommandHandlerArgs } from '@sie/core';
import { normalizeUsername } from '@sie/shared';
import type { WalkonService } from './service.js';

export function registerCommands(ctx: ModuleContext, svc: WalkonService): void {
  const { commands } = ctx;

  commands.register({
    module: 'walkon',
    trigger: '!walkon',
    subcommand: 'nominate',
    permission: 'subscriber',
    description: 'Nominate a walk-on song. Format: !walkon nominate @user | Title - Artist | url | 0:43-0:53 | reason',
    handler: async (args) => handleNominate(args, svc),
  });

  commands.register({
    module: 'walkon',
    trigger: '!walkon',
    subcommand: 'vote',
    permission: 'subscriber',
    description: 'Vote yes/no on a pending walk-on. Format: !walkon vote @user yes',
    handler: async (args) => handleVote(args, svc),
  });

  commands.register({
    module: 'walkon',
    trigger: '!walkon',
    subcommand: 'status',
    permission: 'everyone',
    description: 'Show walk-on status for a user.',
    handler: async (args) => handleStatus(args, svc),
  });

  commands.register({
    module: 'walkon',
    trigger: '!walkon',
    subcommand: 'pending',
    permission: 'everyone',
    description: 'List currently-voting walk-on nominations.',
    handler: async (args) => handlePending(args, svc),
  });

  // ---- Mod actions ----

  commands.register({
    module: 'walkon',
    trigger: '!walkon',
    subcommand: 'ready',
    permission: 'mod',
    description: '!walkon ready @user filename.mp3',
    handler: async (args) => handleReady(args, svc),
  });

  commands.register({
    module: 'walkon',
    trigger: '!walkon',
    subcommand: 'reject',
    permission: 'mod',
    description: '!walkon reject @user reason...',
    handler: async (args) => handleReject(args, svc),
  });

  commands.register({
    module: 'walkon',
    trigger: '!walkon',
    subcommand: 'timestamp',
    permission: 'mod',
    description: '!walkon timestamp @user 0:45-0:55',
    handler: async (args) => handleTimestamp(args, svc),
  });

  commands.register({
    module: 'walkon',
    trigger: '!walkon',
    subcommand: 'disable',
    permission: 'mod',
    description: '!walkon disable @user',
    handler: async (args) => handleDisable(args, svc),
  });

  commands.register({
    module: 'walkon',
    trigger: '!walkon',
    subcommand: 'resetplayed',
    permission: 'mod',
    description: '!walkon resetplayed @user',
    handler: async (args) => handleResetPlayed(args, svc),
  });

  commands.register({
    module: 'walkon',
    trigger: '!walkon',
    subcommand: 'test',
    permission: 'mod',
    description: '!walkon test @user',
    handler: async (args) => handleTest(args, svc),
  });
}

// ---------------- handlers ----------------

async function handleNominate({ msg, rawArgs, reply, logger }: CommandHandlerArgs, svc: WalkonService) {
  // Format: @user | Title - Artist | link | 0:43-0:53 | reason
  const parts = rawArgs.split('|').map((s) => s.trim()).filter(Boolean);
  if (parts.length < 4) {
    return reply('Usage: !walkon nominate @user | Title - Artist | url | 0:43-0:53 | reason');
  }
  const [targetRaw, titleArtist, link, range, reason] = parts as [string, string, string, string, string?];
  const dashIdx = titleArtist.lastIndexOf(' - ');
  const songTitle = dashIdx === -1 ? titleArtist : titleArtist.slice(0, dashIdx).trim();
  const artist = dashIdx === -1 ? undefined : titleArtist.slice(dashIdx + 3).trim();

  const nominator = svc.upsertUser({
    twitchUserId: msg.user.id,
    login: msg.user.login,
    displayName: msg.user.displayName,
    isSubscriber: msg.user.isSubscriber || msg.user.isMod || msg.user.isBroadcaster,
  });
  try {
    const { id } = svc.nominate({
      nominator: { userId: nominator, isSubscriber: true },
      targetLogin: targetRaw,
      songTitle,
      artist,
      link,
      timestampRange: range,
      reason,
    });
    return reply(`Nominated walk-on #${id} for ${normalizeUsername(targetRaw)}. Vote with !walkon vote @${normalizeUsername(targetRaw)} yes`);
  } catch (err) {
    logger.warn({ err }, 'nominate failed');
    return reply((err as Error).message);
  }
}

export function parseVoteCommandArgs(rawArgs: string): { targetLogin: string; yes: boolean } | null {
  const tokens = rawArgs.trim().split(/\s+/).filter(Boolean);
  if (tokens.length !== 2) return null;
  const [targetLogin, voteRaw] = tokens as [string, string];
  const vote = voteRaw.toLowerCase();
  if (vote !== 'yes' && vote !== 'no') return null;
  return { targetLogin, yes: vote === 'yes' };
}

async function handleVote({ msg, rawArgs, reply, logger }: CommandHandlerArgs, svc: WalkonService) {
  const parsed = parseVoteCommandArgs(rawArgs);
  if (!parsed) return reply('Usage: !walkon vote @user yes|no');

  const voter = svc.upsertUser({
    twitchUserId: msg.user.id,
    login: msg.user.login,
    displayName: msg.user.displayName,
    isSubscriber: msg.user.isSubscriber || msg.user.isMod || msg.user.isBroadcaster,
  });
  try {
    const r = svc.vote({
      voter: { userId: voter, isSubscriber: true },
      targetLogin: parsed.targetLogin,
      yes: parsed.yes,
    });
    return reply(`Vote recorded. ${r.yes} yes / ${r.no} no${r.status === 'queued' ? ' — moved to clip queue!' : ''}`);
  } catch (err) {
    logger.warn({ err }, 'vote failed');
    return reply((err as Error).message);
  }
}

async function handleStatus({ rawArgs, reply }: CommandHandlerArgs, svc: WalkonService) {
  const target = rawArgs.trim();
  if (!target) return reply('Usage: !walkon status @user');
  const user = svc.getUserByLogin(target);
  if (!user) return reply('No such user.');
  const ready = svc.getReadySong(user.id);
  if (ready && ready.enabled) return reply(`${normalizeUsername(target)} has a ready walk-on (${ready.audioFilename}).`);
  if (ready && !ready.enabled) return reply(`${normalizeUsername(target)} has a disabled walk-on.`);
  return reply(`${normalizeUsername(target)} has no ready walk-on.`);
}

async function handlePending({ reply }: CommandHandlerArgs, svc: WalkonService) {
  const list = svc.listByStatus('voting', 5);
  if (list.length === 0) return reply('No nominations currently in voting.');
  return reply(
    list
      .map((n) => `#${n.id} target=${n.targetUserId} ${n.songTitle} ${n.yesVotes}y/${n.noVotes}n`)
      .join('  |  ')
  );
}

async function handleReady({ msg, rawArgs, reply, logger }: CommandHandlerArgs, svc: WalkonService) {
  const tokens = rawArgs.trim().split(/\s+/);
  if (tokens.length < 2) return reply('Usage: !walkon ready @user filename.mp3');
  const [target, filename] = tokens as [string, string];
  const user = svc.getUserByLogin(target);
  if (!user) return reply('No such user.');
  // Find the most recent queued nomination for this target.
  const queued = svc.listByStatus('queued').find((n) => n.targetUserId === user.id);
  if (!queued) return reply('No queued nomination for that user.');
  const actor = svc.upsertUser({
    twitchUserId: msg.user.id,
    login: msg.user.login,
    displayName: msg.user.displayName,
    isSubscriber: true,
  });
  try {
    svc.markReady({ actorUserId: actor, nominationId: queued.id, filename });
    return reply(`Marked walk-on #${queued.id} ready (${filename}).`);
  } catch (err) {
    logger.warn({ err }, 'markReady failed');
    return reply((err as Error).message);
  }
}

async function handleReject({ msg, rawArgs, reply, logger }: CommandHandlerArgs, svc: WalkonService) {
  const m = rawArgs.match(/^\s*(\S+)\s+(.+)$/);
  if (!m) return reply('Usage: !walkon reject @user reason...');
  const target = m[1]!;
  const reason = m[2]!;
  const user = svc.getUserByLogin(target);
  if (!user) return reply('No such user.');
  const nom = [...svc.listByStatus('voting'), ...svc.listByStatus('queued')].find(
    (n) => n.targetUserId === user.id
  );
  if (!nom) return reply('No active nomination for that user.');
  const actor = svc.upsertUser({
    twitchUserId: msg.user.id,
    login: msg.user.login,
    displayName: msg.user.displayName,
    isSubscriber: true,
  });
  try {
    svc.reject({ actorUserId: actor, nominationId: nom.id, reason });
    return reply(`Rejected walk-on #${nom.id}.`);
  } catch (err) {
    logger.warn({ err }, 'reject failed');
    return reply((err as Error).message);
  }
}

async function handleTimestamp({ msg, rawArgs, reply, logger }: CommandHandlerArgs, svc: WalkonService) {
  const tokens = rawArgs.trim().split(/\s+/);
  if (tokens.length < 2) return reply('Usage: !walkon timestamp @user 0:45-0:55');
  const [target, range] = tokens as [string, string];
  const user = svc.getUserByLogin(target);
  if (!user) return reply('No such user.');
  const nom = [...svc.listByStatus('voting'), ...svc.listByStatus('queued')].find(
    (n) => n.targetUserId === user.id
  );
  if (!nom) return reply('No active nomination.');
  const actor = svc.upsertUser({
    twitchUserId: msg.user.id,
    login: msg.user.login,
    displayName: msg.user.displayName,
    isSubscriber: true,
  });
  try {
    svc.changeTimestamp({ actorUserId: actor, nominationId: nom.id, range });
    return reply(`Updated timestamp on walk-on #${nom.id}.`);
  } catch (err) {
    logger.warn({ err }, 'timestamp failed');
    return reply((err as Error).message);
  }
}

async function handleDisable({ msg, rawArgs, reply }: CommandHandlerArgs, svc: WalkonService) {
  const user = svc.getUserByLogin(rawArgs.trim());
  if (!user) return reply('No such user.');
  const actor = svc.upsertUser({ login: msg.user.login, isSubscriber: true });
  svc.disableSong({ actorUserId: actor, targetUserId: user.id });
  return reply(`Disabled walk-on for @${rawArgs.trim().replace(/^@/, '')}.`);
}

async function handleResetPlayed({ msg, rawArgs, reply }: CommandHandlerArgs, svc: WalkonService) {
  const user = svc.getUserByLogin(rawArgs.trim());
  if (!user) return reply('No such user.');
  const actor = svc.upsertUser({ login: msg.user.login, isSubscriber: true });
  svc.resetPlayed({ actorUserId: actor, targetUserId: user.id });
  return reply(`Reset played status for @${rawArgs.trim().replace(/^@/, '')}.`);
}

async function handleTest({ rawArgs, reply }: CommandHandlerArgs, svc: WalkonService) {
  const user = svc.getUserByLogin(rawArgs.trim());
  if (!user) return reply('No such user.');
  const r = await svc.testPlay(user.id);
  return reply(r.ok ? 'Test play sent.' : `Test play failed: ${r.message}`);
}
