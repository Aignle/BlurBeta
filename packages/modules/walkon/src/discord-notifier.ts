import type { ModuleContext } from '@sie/core';
import type { WalkonNomination } from '@sie/shared';

/**
 * Posts the "Clip Queue" embed when a nomination crosses the threshold.
 * Uses webhook only — designed to be replaced later with a real bot if you
 * want buttons.
 */
export async function postQueuedToDiscord(
  ctx: ModuleContext,
  nom: WalkonNomination
): Promise<void> {
  const target = ctx.db
    .prepare<[number], { twitch_login: string; display_name: string | null }>(
      'SELECT twitch_login, display_name FROM users WHERE id = ?'
    )
    .get(nom.targetUserId);
  const nominator = ctx.db
    .prepare<[number], { twitch_login: string; display_name: string | null }>(
      'SELECT twitch_login, display_name FROM users WHERE id = ?'
    )
    .get(nom.nominatorUserId);

  const targetName = target?.display_name ?? target?.twitch_login ?? 'unknown';
  const nominatorName = nominator?.display_name ?? nominator?.twitch_login ?? 'unknown';
  const fmtTs = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const suggestedFile = (target?.twitch_login ?? 'user') + '_' + slug(nom.songTitle) + '.mp3';

  const content =
    `🎵 **Walk-On Clip Queue**\n` +
    `Target: @${targetName}\n` +
    `Nominated by: @${nominatorName}\n` +
    `Song: ${nom.songTitle}\n` +
    (nom.artist ? `Artist: ${nom.artist}\n` : '') +
    `Link: ${nom.link}\n` +
    `Suggested clip: ${fmtTs(nom.clipStartSeconds)}-${fmtTs(nom.clipEndSeconds)}\n` +
    `Votes: ${nom.yesVotes} yes / ${nom.noVotes} no\n` +
    (nom.reason ? `Reason: ${nom.reason}\n` : '') +
    `\nNext step:\n` +
    `Clip the audio and save it on the Gaming PC as:\n` +
    `\`${suggestedFile}\`\n` +
    `Then run:\n` +
    `\`!walkon ready ${target?.twitch_login} ${suggestedFile}\``;

  await ctx.discord.postWebhook({ content });
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}
