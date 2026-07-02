import type { ViewerIdentity } from '@sie/shared';

export type CurseType = 'galaxy_clarity';

export type CurseStatus =
  | 'requested'
  | 'rejected'
  | 'applied'
  | 'extended'
  | 'cleared'
  | 'expired'
  | 'failed';

export type ActiveCurse = {
  id: string;
  curseType: CurseType;
  label: string;
  status: CurseStatus;
  startedAt: string;
  expiresAt: string;
  correlationId: string;
  sourceEventId: string;
  viewer?: ViewerIdentity;
  metadata?: Record<string, unknown>;
};

export type ClarityState = {
  score: number;
  updatedAt: string;
  reason?: string;
};

export interface CurseModuleState {
  clarity: ClarityState;
  likeAccumulator: number;
}

export interface CurseOutputConfig {
  overlayEnabled: boolean;
  obsEnabled: boolean;
  obsSourceName: string;
  obsFilterName: string;
  serialEnabled: boolean;
  serialCommand: string;
  serialDurationMs: number;
  audioEnabled: boolean;
  audioFile: string;
}

export interface CurseModuleConfig {
  enabled: boolean;
  globalCooldownMs: number;
  viewerCooldownMs: number;
  typeCooldownMs: number;
  galaxyDurationMs: number;
  likesPerClarityPoint: number;
  followScoreDelta: number;
  messageKeyword: string;
  allowLiveTikTokInput: boolean;
  outputs: CurseOutputConfig;
}

export interface CurseLiveTikTokGateState {
  armed: boolean;
  updatedAt: string;
  armedAt?: string | null;
  disarmedAt?: string | null;
  lastChangedBy?: string | null;
  reason?: string | null;
}

export interface CurseLiveTikTokGateStatus {
  configAllowsInput: boolean;
  armed: boolean;
  canProcessLiveInput: boolean;
  blockedReason?: string;
  updatedAt: string;
  armedAt?: string | null;
  disarmedAt?: string | null;
  lastChangedBy?: string | null;
}

export interface CurseModuleDiagnostics {
  enabled: boolean;
  configValid: boolean;
  configErrors: string[];
  configuredOutputs: {
    overlay: boolean;
    obs: boolean;
    serial: boolean;
    audio: boolean;
  };
  clarityScore: number;
  activeCurseCount: number;
  cooldowns: {
    globalMs: number;
    viewerMs: number;
    typeMs: number;
  };
  liveTikTokGate: CurseLiveTikTokGateStatus;
}

export interface CurseStateSnapshot extends CurseModuleDiagnostics {
  clarity: ClarityState;
  likeAccumulator: number;
  activeCurses: ActiveCurse[];
  cooldownsActive: Array<{
    key: string;
    scope: string;
    expiresAt: string;
    reason?: string | null;
    metadata?: unknown;
  }>;
  recentEvents: Array<Record<string, unknown>>;
  outputDependencies: Record<string, unknown>;
}

export interface CurseApplyRequest {
  curseType: CurseType;
  viewer?: ViewerIdentity;
  ignoreCooldowns?: boolean;
}

export function readCurseModuleConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): CurseModuleConfig {
  const overlayEnabledDefault = env.OVERLAY_TCP_ENABLED === '1';
  return {
    enabled: env.CURSE_ENABLED === '1',
    globalCooldownMs: Math.max(0, Number(env.CURSE_GLOBAL_COOLDOWN_MS ?? 10000)),
    viewerCooldownMs: Math.max(0, Number(env.CURSE_VIEWER_COOLDOWN_MS ?? 30000)),
    typeCooldownMs: Math.max(0, Number(env.CURSE_TYPE_COOLDOWN_MS ?? 15000)),
    galaxyDurationMs: Math.max(1000, Number(env.CURSE_GALAXY_DURATION_MS ?? 30000)),
    likesPerClarityPoint: Math.max(
      1,
      Number(env.CURSE_LIKES_PER_CLARITY_POINT ?? 500)
    ),
    followScoreDelta: Number(env.CURSE_FOLLOW_SCORE_DELTA ?? 1),
    messageKeyword: (env.CURSE_MESSAGE_KEYWORD ?? '').trim(),
    allowLiveTikTokInput: env.CURSE_ALLOW_LIVE_TIKTOK_INPUT === '1',
    outputs: {
      overlayEnabled:
        env.CURSE_OVERLAY_ENABLED != null
          ? env.CURSE_OVERLAY_ENABLED === '1'
          : overlayEnabledDefault,
      obsEnabled: env.CURSE_OBS_ENABLED === '1',
      obsSourceName: (env.CURSE_OBS_SOURCE_NAME ?? '').trim(),
      obsFilterName: (env.CURSE_OBS_FILTER_NAME ?? '').trim(),
      serialEnabled: env.CURSE_SERIAL_ENABLED === '1',
      serialCommand: (env.CURSE_SERIAL_COMMAND ?? 'spray').trim(),
      serialDurationMs: Math.max(0, Number(env.CURSE_SERIAL_DURATION_MS ?? 250)),
      audioEnabled: env.CURSE_AUDIO_ENABLED === '1',
      audioFile: (env.CURSE_AUDIO_FILE ?? '').trim(),
    },
  };
}

export function validateCurseModuleConfig(cfg: CurseModuleConfig): string[] {
  const errors: string[] = [];
  if (cfg.outputs.obsEnabled) {
    if (!cfg.outputs.obsSourceName) {
      errors.push('CURSE_OBS_SOURCE_NAME is required when CURSE_OBS_ENABLED=1');
    }
    if (!cfg.outputs.obsFilterName) {
      errors.push('CURSE_OBS_FILTER_NAME is required when CURSE_OBS_ENABLED=1');
    }
  }
  if (cfg.outputs.serialEnabled && !cfg.outputs.serialCommand) {
    errors.push('CURSE_SERIAL_COMMAND is required when CURSE_SERIAL_ENABLED=1');
  }
  if (cfg.outputs.audioEnabled && !cfg.outputs.audioFile) {
    errors.push('CURSE_AUDIO_FILE is required when CURSE_AUDIO_ENABLED=1');
  }
  return errors;
}
