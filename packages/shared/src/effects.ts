import type { EngineEventSource } from './engine-events.js';

export type EffectTarget = 'obs' | 'overlay' | 'arduino' | 'agent';

export type EffectIntent =
  | {
      kind: 'obs.sceneItem.setVisible';
      target: 'obs';
      payload: {
        sceneName: string;
        sourceName: string;
        visible: boolean;
      };
    }
  | {
      kind: 'obs.sourceFilter.setEnabled';
      target: 'obs';
      payload: {
        sourceName: string;
        filterName: string;
        enabled: boolean;
      };
    }
  | {
      kind: 'obs.reset';
      target: 'obs';
      payload: Record<string, never>;
    }
  | {
      kind: 'overlay.curse.show';
      target: 'overlay';
      payload: {
        curseId: string;
        label: string;
        durationMs: number;
      };
    }
  | {
      kind: 'overlay.clear';
      target: 'overlay';
      payload: Record<string, never>;
    }
  | {
      kind: 'serial.command';
      target: 'arduino';
      payload: {
        command: string;
        args?: Record<string, unknown>;
      };
    }
  | {
      kind: 'serial.reset';
      target: 'arduino';
      payload: Record<string, never>;
    }
  | {
      kind: 'audio.play';
      target: 'agent';
      payload: {
        filename: string;
        mode: 'normal' | 'test' | 'preempt';
      };
    }
  | {
      kind: 'audio.stop';
      target: 'agent';
      payload: Record<string, never>;
    };

export type EffectExecutionStatus =
  | 'accepted'
  | 'started'
  | 'completed'
  | 'failed'
  | 'timed_out'
  | 'skipped'
  | 'dry_run';

export type EffectExecutionResult = {
  effectId: string;
  status: EffectExecutionStatus;
  connectorId: string;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  message?: string;
  details?: Record<string, unknown>;
};

export type EffectDispatchCommand<TIntent extends EffectIntent = EffectIntent> = {
  effectId: string;
  requestedAt: string;
  correlationId: string;
  causationId?: string;
  source: EngineEventSource;
  moduleId?: string;
  actorUserId?: number | null;
  sessionId?: number | null;
  dryRun: boolean;
  intent: TIntent;
};
