import type { ActiveCurseRecord, SettingsStore } from '@sie/core';
import type {
  ActiveCurse,
  CurseLiveTikTokGateState,
  CurseModuleState,
} from './types.js';

const MODULE_ID = 'curse';
const STATE_KEY = 'state';
const LIVE_TIKTOK_GATE_KEY = 'live_tiktok_gate';

export function defaultCurseModuleState(nowIso: string): CurseModuleState {
  return {
    clarity: {
      score: 0,
      updatedAt: nowIso,
      reason: 'initial',
    },
    likeAccumulator: 0,
  };
}

export function loadCurseModuleState(
  settings: SettingsStore,
  nowIso: string
): CurseModuleState {
  const raw = settings.get<CurseModuleState>(MODULE_ID, STATE_KEY, defaultCurseModuleState(nowIso));
  const score =
    typeof raw?.clarity?.score === 'number' && Number.isFinite(raw.clarity.score)
      ? raw.clarity.score
      : 0;
  const updatedAt =
    typeof raw?.clarity?.updatedAt === 'string' && raw.clarity.updatedAt.trim().length > 0
      ? raw.clarity.updatedAt
      : nowIso;
  const likeAccumulator =
    typeof raw?.likeAccumulator === 'number' && Number.isFinite(raw.likeAccumulator)
      ? raw.likeAccumulator
      : 0;
  return {
    clarity: {
      score,
      updatedAt,
      reason: raw?.clarity?.reason,
    },
    likeAccumulator,
  };
}

export function saveCurseModuleState(
  settings: SettingsStore,
  state: CurseModuleState
): void {
  settings.set(MODULE_ID, STATE_KEY, state);
}

export function defaultLiveTikTokGateState(nowIso: string): CurseLiveTikTokGateState {
  return {
    armed: false,
    updatedAt: nowIso,
    disarmedAt: nowIso,
    lastChangedBy: 'startup_default',
    reason: 'startup_default_disarmed',
  };
}

export function loadLiveTikTokGateState(
  settings: SettingsStore,
  nowIso: string
): CurseLiveTikTokGateState {
  const raw = settings.get<CurseLiveTikTokGateState>(
    MODULE_ID,
    LIVE_TIKTOK_GATE_KEY,
    defaultLiveTikTokGateState(nowIso)
  );
  return {
    armed: raw?.armed === true,
    updatedAt:
      typeof raw?.updatedAt === 'string' && raw.updatedAt.trim().length > 0
        ? raw.updatedAt
        : nowIso,
    armedAt:
      typeof raw?.armedAt === 'string' && raw.armedAt.trim().length > 0
        ? raw.armedAt
        : null,
    disarmedAt:
      typeof raw?.disarmedAt === 'string' && raw.disarmedAt.trim().length > 0
        ? raw.disarmedAt
        : null,
    lastChangedBy:
      typeof raw?.lastChangedBy === 'string' && raw.lastChangedBy.trim().length > 0
        ? raw.lastChangedBy
        : null,
    reason:
      typeof raw?.reason === 'string' && raw.reason.trim().length > 0
        ? raw.reason
        : null,
  };
}

export function saveLiveTikTokGateState(
  settings: SettingsStore,
  state: CurseLiveTikTokGateState
): void {
  settings.set(MODULE_ID, LIVE_TIKTOK_GATE_KEY, state);
}

export function activeCurseToRecord(curse: ActiveCurse): ActiveCurseRecord {
  return {
    id: curse.id,
    curseType: curse.curseType,
    target:
      curse.viewer?.platformUserId ??
      curse.viewer?.username ??
      curse.viewer?.displayName ??
      null,
    status: curse.status,
    startedAt: curse.startedAt,
    expiresAt: curse.expiresAt,
    correlationId: curse.correlationId,
    metadataJson: JSON.stringify({
      moduleId: MODULE_ID,
      label: curse.label,
      sourceEventId: curse.sourceEventId,
      viewer: curse.viewer,
      metadata: curse.metadata ?? {},
    }),
    updatedAt: new Date().toISOString(),
  };
}

export function recordToActiveCurse(record: ActiveCurseRecord): ActiveCurse {
  const meta = safeJson(record.metadataJson);
  return {
    id: record.id,
    curseType: record.curseType as ActiveCurse['curseType'],
    label:
      typeof meta.label === 'string' && meta.label.trim().length > 0
        ? meta.label
        : record.curseType,
    status: record.status as ActiveCurse['status'],
    startedAt: record.startedAt ?? record.updatedAt ?? new Date().toISOString(),
    expiresAt: record.expiresAt ?? record.updatedAt ?? new Date().toISOString(),
    correlationId: record.correlationId ?? `curse:${record.id}`,
    sourceEventId:
      typeof meta.sourceEventId === 'string' && meta.sourceEventId.trim().length > 0
        ? meta.sourceEventId
        : record.id,
    viewer: isViewerIdentity(meta.viewer) ? meta.viewer : undefined,
    metadata:
      meta.metadata && typeof meta.metadata === 'object' && !Array.isArray(meta.metadata)
        ? (meta.metadata as Record<string, unknown>)
        : {},
  };
}

function safeJson(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function isViewerIdentity(value: unknown): value is ActiveCurse['viewer'] {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
