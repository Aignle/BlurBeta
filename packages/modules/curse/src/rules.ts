import type {
  IntakeViewerFollowEvent,
  IntakeViewerGiftEvent,
  IntakeViewerMessageEvent,
  ViewerIdentity,
} from '@sie/shared';
import { GALAXY_CURSE_LABEL, GALAXY_CURSE_TYPE } from './fixtures.js';
import type { CurseModuleConfig, CurseType } from './types.js';

export interface CurseRuleMatch {
  curseType: CurseType;
  label: string;
  durationMs: number;
  viewer?: ViewerIdentity;
  sourceEventId: string;
  metadata?: Record<string, unknown>;
}

export function matchGiftCurse(
  event: IntakeViewerGiftEvent,
  cfg: CurseModuleConfig
): CurseRuleMatch | null {
  if (normalizeName(event.payload.gift.name) !== 'galaxy') {
    return null;
  }
  return {
    curseType: GALAXY_CURSE_TYPE,
    label: GALAXY_CURSE_LABEL,
    durationMs: cfg.galaxyDurationMs,
    viewer: event.payload.viewer,
    sourceEventId: event.id,
    metadata: {
      platform: event.payload.platform,
      gift: event.payload.gift,
    },
  };
}

export function matchMessageCurse(
  event: IntakeViewerMessageEvent,
  cfg: CurseModuleConfig
): CurseRuleMatch | null {
  if (!cfg.messageKeyword) {
    return null;
  }
  if (event.payload.platform !== 'manual' && event.payload.platform !== 'fixture') {
    return null;
  }
  if (!event.payload.message.text.toLowerCase().includes(cfg.messageKeyword.toLowerCase())) {
    return null;
  }
  return {
    curseType: GALAXY_CURSE_TYPE,
    label: GALAXY_CURSE_LABEL,
    durationMs: cfg.galaxyDurationMs,
    viewer: event.payload.viewer,
    sourceEventId: event.id,
    metadata: {
      platform: event.payload.platform,
      keyword: cfg.messageKeyword,
      message: event.payload.message.text,
    },
  };
}

export function computeLikeSpend(
  currentAccumulator: number,
  likeCount: number,
  likesPerClarityPoint: number
): {
  spendDelta: number;
  nextAccumulator: number;
  consumedLikes: number;
} {
  const total = currentAccumulator + Math.max(0, likeCount);
  const points = Math.floor(total / Math.max(1, likesPerClarityPoint));
  return {
    spendDelta: points,
    nextAccumulator: total % Math.max(1, likesPerClarityPoint),
    consumedLikes: points * Math.max(1, likesPerClarityPoint),
  };
}

export function computeFollowDelta(
  event: IntakeViewerFollowEvent,
  cfg: CurseModuleConfig
): number {
  const count = Math.max(1, event.payload.follow.count ?? 1);
  return cfg.followScoreDelta * count;
}

function normalizeName(value: string): string {
  return value.trim().toLowerCase();
}
