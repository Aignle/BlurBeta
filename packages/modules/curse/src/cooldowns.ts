import type { RuntimeStateStore } from '@sie/core';
import type { ViewerIdentity } from '@sie/shared';
import type { CurseModuleConfig, CurseType } from './types.js';

export interface CooldownBlock {
  key: string;
  scope: string;
  expiresAt: string;
  reason?: string | null;
}

export function viewerIdentityKey(viewer?: ViewerIdentity): string {
  if (!viewer) return 'anonymous';
  return (
    viewer.platformUserId ??
    viewer.username ??
    viewer.displayName?.trim().toLowerCase() ??
    'anonymous'
  );
}

export function globalCooldownKey(): string {
  return 'curse:global';
}

export function typeCooldownKey(curseType: CurseType): string {
  return `curse:type:${curseType}`;
}

export function viewerCooldownKey(viewer?: ViewerIdentity): string {
  return `curse:viewer:${viewer?.platform ?? 'unknown'}:${viewerIdentityKey(viewer)}`;
}

export function findCooldownBlocks(
  runtime: RuntimeStateStore,
  cfg: CurseModuleConfig,
  curseType: CurseType,
  viewer: ViewerIdentity | undefined,
  nowIso: string
): CooldownBlock[] {
  const blocks: CooldownBlock[] = [];
  const keys = [
    { key: globalCooldownKey(), enabled: cfg.globalCooldownMs > 0 },
    { key: typeCooldownKey(curseType), enabled: cfg.typeCooldownMs > 0 },
    { key: viewerCooldownKey(viewer), enabled: cfg.viewerCooldownMs > 0 },
  ];
  for (const item of keys) {
    if (!item.enabled) continue;
    const hit = runtime.getCooldown(item.key);
    if (hit && hit.expiresAt > nowIso) {
      blocks.push({
        key: hit.key,
        scope: hit.scope,
        expiresAt: hit.expiresAt,
        reason: hit.reason,
      });
    }
  }
  return blocks;
}

export function applyCooldowns(
  runtime: RuntimeStateStore,
  cfg: CurseModuleConfig,
  curseType: CurseType,
  viewer: ViewerIdentity | undefined,
  now: Date,
  correlationId: string
): void {
  upsert(runtime, globalCooldownKey(), 'global', cfg.globalCooldownMs, now, correlationId, curseType);
  upsert(runtime, typeCooldownKey(curseType), `type:${curseType}`, cfg.typeCooldownMs, now, correlationId, curseType);
  upsert(
    runtime,
    viewerCooldownKey(viewer),
    `viewer:${viewer?.platform ?? 'unknown'}:${viewerIdentityKey(viewer)}`,
    cfg.viewerCooldownMs,
    now,
    correlationId,
    curseType
  );
}

function upsert(
  runtime: RuntimeStateStore,
  key: string,
  scope: string,
  durationMs: number,
  now: Date,
  correlationId: string,
  curseType: CurseType
): void {
  if (durationMs <= 0) return;
  runtime.upsertCooldown({
    key,
    scope,
    expiresAt: new Date(now.getTime() + durationMs).toISOString(),
    reason: 'curse cooldown',
    metadataJson: JSON.stringify({
      moduleId: 'curse',
      curseType,
      correlationId,
    }),
  });
}
