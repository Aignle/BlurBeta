import type { EffectIntent } from '@sie/shared';
import type { ActiveCurse, CurseModuleConfig } from './types.js';

export function buildApplyEffects(
  cfg: CurseModuleConfig,
  curse: ActiveCurse
): EffectIntent[] {
  const effects: EffectIntent[] = [];

  if (cfg.outputs.overlayEnabled) {
    effects.push({
      kind: 'overlay.curse.show',
      target: 'overlay',
      payload: {
        curseId: curse.id,
        label: curse.label,
        durationMs: Math.max(
          1000,
          new Date(curse.expiresAt).getTime() - new Date(curse.startedAt).getTime()
        ),
      },
    });
  }

  if (cfg.outputs.obsEnabled) {
    effects.push({
      kind: 'obs.sourceFilter.setEnabled',
      target: 'obs',
      payload: {
        sourceName: cfg.outputs.obsSourceName,
        filterName: cfg.outputs.obsFilterName,
        enabled: true,
      },
    });
  }

  if (cfg.outputs.serialEnabled) {
    effects.push({
      kind: 'serial.command',
      target: 'arduino',
      payload: {
        command: cfg.outputs.serialCommand,
        args: {
          durationMs: cfg.outputs.serialDurationMs,
        },
      },
    });
  }

  if (cfg.outputs.audioEnabled && cfg.outputs.audioFile) {
    effects.push({
      kind: 'audio.play',
      target: 'agent',
      payload: {
        filename: cfg.outputs.audioFile,
        mode: 'normal',
      },
    });
  }

  return effects;
}

export function buildClearEffects(cfg: CurseModuleConfig): EffectIntent[] {
  const effects: EffectIntent[] = [];
  if (cfg.outputs.overlayEnabled) {
    effects.push({
      kind: 'overlay.clear',
      target: 'overlay',
      payload: {},
    });
  }
  if (cfg.outputs.obsEnabled) {
    effects.push({
      kind: 'obs.sourceFilter.setEnabled',
      target: 'obs',
      payload: {
        sourceName: cfg.outputs.obsSourceName,
        filterName: cfg.outputs.obsFilterName,
        enabled: false,
      },
    });
  }
  if (cfg.outputs.serialEnabled) {
    effects.push({
      kind: 'serial.reset',
      target: 'arduino',
      payload: {},
    });
  }
  return effects;
}
