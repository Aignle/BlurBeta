import type { EventActorContext, EngineEventEnvelope } from './engine-events.js';

export const INTAKE_VIEWER_EVENT_TYPES = [
  'intake.viewer.gift',
  'intake.viewer.message',
  'intake.viewer.follow',
  'intake.viewer.like',
  'intake.viewer.subscribe',
  'intake.viewer.share',
] as const;

export type IntakeViewerEventType = (typeof INTAKE_VIEWER_EVENT_TYPES)[number];

export type IntakePlatform = 'tiktok' | 'twitch' | 'manual' | 'fixture';

export type ViewerIdentity = {
  platform: IntakePlatform;
  platformUserId?: string;
  displayName?: string;
  username?: string;
};

export interface ViewerEventBasePayload extends EventActorContext {
  platform: IntakePlatform;
  viewer: ViewerIdentity;
  rawPlatformEventType?: string;
  raw?: unknown;
}

export interface ViewerGiftPayload extends ViewerEventBasePayload {
  gift: {
    id?: string;
    name: string;
    count: number;
    value?: number;
    repeatId?: string;
    streakId?: string;
    isStreakFinal?: boolean;
  };
}

export interface ViewerMessagePayload extends ViewerEventBasePayload {
  message: {
    text: string;
  };
}

export interface ViewerFollowPayload extends ViewerEventBasePayload {
  follow: {
    count?: number;
  };
}

export interface ViewerLikePayload extends ViewerEventBasePayload {
  like: {
    count: number;
    totalCount?: number;
  };
}

export interface ViewerSubscribePayload extends ViewerEventBasePayload {
  subscription: {
    tier?: string;
    count?: number;
    message?: string;
  };
}

export interface ViewerSharePayload extends ViewerEventBasePayload {
  share: {
    count?: number;
    target?: string;
  };
}

export type IntakeViewerGiftEvent = EngineEventEnvelope<
  'intake.viewer.gift',
  ViewerGiftPayload
>;
export type IntakeViewerMessageEvent = EngineEventEnvelope<
  'intake.viewer.message',
  ViewerMessagePayload
>;
export type IntakeViewerFollowEvent = EngineEventEnvelope<
  'intake.viewer.follow',
  ViewerFollowPayload
>;
export type IntakeViewerLikeEvent = EngineEventEnvelope<
  'intake.viewer.like',
  ViewerLikePayload
>;
export type IntakeViewerSubscribeEvent = EngineEventEnvelope<
  'intake.viewer.subscribe',
  ViewerSubscribePayload
>;
export type IntakeViewerShareEvent = EngineEventEnvelope<
  'intake.viewer.share',
  ViewerSharePayload
>;

export type IntakeViewerEvent =
  | IntakeViewerGiftEvent
  | IntakeViewerMessageEvent
  | IntakeViewerFollowEvent
  | IntakeViewerLikeEvent
  | IntakeViewerSubscribeEvent
  | IntakeViewerShareEvent;

export function isIntakeViewerEventType(value: string): value is IntakeViewerEventType {
  return INTAKE_VIEWER_EVENT_TYPES.includes(value as IntakeViewerEventType);
}
