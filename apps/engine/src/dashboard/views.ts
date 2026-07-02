import type { ActiveCurseRecord, ActiveEffectRecord, ConnectorHealth, CooldownRecord } from '@sie/core';
import type { WalkonNomination } from '@sie/shared';

export function renderHome(model: {
  sessionId: number | null;
  voting: WalkonNomination[];
  queued: WalkonNomination[];
  ready: WalkonNomination[];
  rejected: WalkonNomination[];
  errors: { ts: number; event: string; data: string | null }[];
  agent: {
    reachable: boolean;
    playing: boolean;
    currentFile: string | null;
    queueLength: number;
    cooldownRemainingSeconds: number;
    version: string | null;
    protocolVersion: number | null;
  };
  connectors: ConnectorHealth[];
  activeEffects: ActiveEffectRecord[];
  activeCurses: ActiveCurseRecord[];
  cooldowns: CooldownRecord[];
  recentEffectFailures: ActiveEffectRecord[];
}): string {
  const escape = (s: string | null | undefined) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
  const fmtTs = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const time = (u: number) => new Date(u * 1000).toLocaleTimeString();
  const card = (title: string, body: string) =>
    `<section class="card"><h2>${escape(title)}</h2>${body}</section>`;

  const nomTable = (list: WalkonNomination[], opts: { showActions: boolean }) => {
    if (list.length === 0) return '<p class="empty">Nothing here.</p>';
    return `<table>
      <thead><tr><th>#</th><th>Target</th><th>Song</th><th>Clip</th><th>Votes</th><th>Status</th>${opts.showActions ? '<th>Actions</th>' : ''}</tr></thead>
      <tbody>
        ${list.map((n) => `
          <tr>
            <td>${n.id}</td>
            <td>${n.targetUserId}</td>
            <td>${escape(n.songTitle)} ${n.artist ? ' - ' + escape(n.artist) : ''}<br><a href="${escape(n.link)}" target="_blank">link</a></td>
            <td>${fmtTs(n.clipStartSeconds)}-${fmtTs(n.clipEndSeconds)}</td>
            <td>${n.yesVotes} / ${n.noVotes}</td>
            <td>${escape(n.status)}</td>
            ${opts.showActions ? `<td>
              ${n.status === 'queued' ? `
                <form method="post" action="/api/walkon/nominations/${n.id}/ready" class="inline">
                  <input name="filename" placeholder="filename.mp3" required>
                  <button>Mark ready</button>
                </form>` : ''}
              <form method="post" action="/api/walkon/nominations/${n.id}/reject" class="inline">
                <input name="reason" placeholder="reason">
                <button>Reject</button>
              </form>
            </td>` : ''}
          </tr>`).join('')}
      </tbody>
    </table>`;
  };

  const connectorList = model.connectors.length === 0
    ? '<p class="empty">No connectors registered.</p>'
    : `<ul class="list">${model.connectors.map((connector) =>
        `<li><strong>${escape(connector.connectorId)}</strong> <span class="pill ${connector.status === 'healthy' ? 'on' : connector.status === 'degraded' ? 'warn' : 'off'}">${escape(connector.status)}</span> ${connector.message ? escape(connector.message) : ''}</li>`
      ).join('')}</ul>`;

  const activeEffects = model.activeEffects.length === 0
    ? '<p class="empty">No active effects.</p>'
    : `<ul class="list">${model.activeEffects.map((effect) =>
        `<li><strong>${escape(effect.effectKind)}</strong> <span class="pill">${escape(effect.status)}</span> ${effect.moduleId ? escape(effect.moduleId) : 'engine'} ${effect.updatedAt ? ' @ ' + escape(effect.updatedAt) : ''}</li>`
      ).join('')}</ul>`;

  const activeCurses = model.activeCurses.length === 0
    ? '<p class="empty">No active curses.</p>'
    : `<ul class="list">${model.activeCurses.map((curse) =>
        `<li><strong>${escape(curse.curseType)}</strong> <span class="pill">${escape(curse.status)}</span> ${curse.expiresAt ? 'until ' + escape(curse.expiresAt) : ''}</li>`
      ).join('')}</ul>`;

  const cooldowns = model.cooldowns.length === 0
    ? '<p class="empty">No active cooldowns.</p>'
    : `<ul class="list">${model.cooldowns.map((cooldown) =>
        `<li><strong>${escape(cooldown.key)}</strong> ${escape(cooldown.scope)} until ${escape(cooldown.expiresAt)}</li>`
      ).join('')}</ul>`;

  const recentEffectFailures = model.recentEffectFailures.length === 0
    ? '<p class="empty">No recent effect failures.</p>'
    : `<ul class="list">${model.recentEffectFailures.map((effect) =>
        `<li><strong>${escape(effect.effectKind)}</strong> ${escape(effect.status)} ${effect.updatedAt ? ' @ ' + escape(effect.updatedAt) : ''}</li>`
      ).join('')}</ul>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Stream Interaction Engine</title>
<style>
  body { font: 14px/1.4 system-ui, sans-serif; margin: 0; background: #0f1115; color: #e8e8e8; }
  header { padding: 14px 20px; background: #1a1d24; border-bottom: 1px solid #272a31; display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; }
  main { padding: 20px; display: grid; gap: 20px; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); }
  .card { background: #1a1d24; padding: 16px; border-radius: 8px; border: 1px solid #272a31; }
  h1 { margin: 0; font-size: 18px; }
  h2 { margin: 0 0 10px; font-size: 14px; text-transform: uppercase; color: #9aa; letter-spacing: 0.05em; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #272a31; vertical-align: top; }
  th { color: #9aa; font-weight: 600; font-size: 12px; }
  .empty { color: #888; font-style: italic; }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; background: #242833; color: #ccd; }
  .pill.on  { background: #14361b; color: #62d178; }
  .pill.off { background: #361414; color: #d76a6a; }
  .pill.warn { background: #3a3012; color: #f0c15a; }
  form.inline { display: inline-flex; gap: 4px; margin-right: 6px; }
  input, button { background: #0f1115; color: #e8e8e8; border: 1px solid #272a31; padding: 4px 8px; border-radius: 4px; }
  button { cursor: pointer; }
  a { color: #6cb6ff; }
  .agent { font-size: 12px; display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .list { margin: 0; padding-left: 18px; }
  pre { white-space: pre-wrap; max-height: 240px; overflow: auto; background: #0f1115; padding: 10px; border-radius: 4px; }
</style>
</head>
<body>
<header>
  <h1>Stream Interaction Engine</h1>
  <div class="agent">
    Agent: <span class="pill ${model.agent.reachable ? 'on' : 'off'}">${model.agent.reachable ? 'reachable' : 'offline'}</span>
    <span class="pill ${model.agent.playing ? 'on' : 'off'}">${model.agent.playing ? 'playing' : 'idle'}</span>
    <span class="pill">queue ${model.agent.queueLength}</span>
    <span class="pill">cooldown ${model.agent.cooldownRemainingSeconds}s</span>
    ${model.agent.currentFile ? `<span class="pill">file ${escape(model.agent.currentFile)}</span>` : ''}
    ${model.agent.version ? `<span class="pill">agent ${escape(model.agent.version)}</span>` : ''}
    ${model.agent.protocolVersion != null ? `<span class="pill">protocol ${model.agent.protocolVersion}</span>` : ''}
    ${model.sessionId ? `<span class="pill on">session #${model.sessionId}</span>` : '<span class="pill off">no session</span>'}
    <form method="post" action="${model.sessionId ? '/api/session/end' : '/api/session/start'}" class="inline">
      <button>${model.sessionId ? 'End session' : 'Start session'}</button>
    </form>
    <form method="post" action="/api/system/panic-reset" class="inline">
      <button>Panic Reset</button>
    </form>
  </div>
</header>
<main>
  ${card('Connectors', connectorList)}
  ${card('Active Effects', activeEffects)}
  ${card('Active Curses', activeCurses)}
  ${card('Cooldowns', cooldowns)}
  ${card('Effect Failures', recentEffectFailures)}
  ${card('Voting', nomTable(model.voting, { showActions: true }))}
  ${card('Clip Queue', nomTable(model.queued, { showActions: true }))}
  ${card('Ready', nomTable(model.ready, { showActions: false }))}
  ${card('Recent Rejected', nomTable(model.rejected, { showActions: false }))}
  ${card('Errors', model.errors.length === 0 ? '<p class="empty">No errors.</p>' : '<pre>' + model.errors.map((e) => `${time(e.ts)}  ${e.event}  ${escape(e.data ?? '')}`).join('\n') + '</pre>')}
</main>
</body>
</html>`;
}
