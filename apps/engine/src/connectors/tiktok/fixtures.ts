import type {
  IntakePlatform,
  ViewerFollowPayload,
  ViewerGiftPayload,
  ViewerLikePayload,
  ViewerMessagePayload,
  ViewerSharePayload,
} from '@sie/shared';

export type TikTokIntakeEventInput =
  | {
      type: 'intake.viewer.gift';
      payload: ViewerGiftPayload;
      upstreamEventId?: string;
    }
  | {
      type: 'intake.viewer.message';
      payload: ViewerMessagePayload;
      upstreamEventId?: string;
    }
  | {
      type: 'intake.viewer.follow';
      payload: ViewerFollowPayload;
      upstreamEventId?: string;
    }
  | {
      type: 'intake.viewer.like';
      payload: ViewerLikePayload;
      upstreamEventId?: string;
    }
  | {
      type: 'intake.viewer.subscribe';
      payload: {
        platform: IntakePlatform;
        viewer: {
          platform: IntakePlatform;
          platformUserId?: string;
          displayName?: string;
          username?: string;
        };
        subscription: {
          tier?: string;
          count?: number;
          message?: string;
        };
        rawPlatformEventType?: string;
        raw?: unknown;
      };
      upstreamEventId?: string;
    }
  | {
      type: 'intake.viewer.share';
      payload: ViewerSharePayload;
      upstreamEventId?: string;
    };

export interface TikTokFixtureDefinition {
  name: string;
  description: string;
  event: TikTokIntakeEventInput;
}

const platform = 'fixture' satisfies IntakePlatform;

export const TIKTOK_FIXTURES: readonly TikTokFixtureDefinition[] = [
  {
    name: 'gift.basic',
    description: 'Single TikTok gift event',
    event: {
      type: 'intake.viewer.gift',
      upstreamEventId: 'fixture-gift-basic',
      payload: {
        platform,
        viewer: {
          platform,
          platformUserId: 'tt-user-100',
          displayName: 'Fixture Gifter',
          username: 'fixturegifter',
        },
        gift: {
          id: 'gift-galaxy',
          name: 'Galaxy',
          count: 1,
          value: 1000,
        },
        rawPlatformEventType: 'gift',
        raw: {
          eventId: 'fixture-gift-basic',
          giftName: 'Galaxy',
        },
      },
    },
  },
  {
    name: 'gift.streak.increment',
    description: 'TikTok streak increment without completion semantics applied',
    event: {
      type: 'intake.viewer.gift',
      upstreamEventId: 'fixture-gift-streak-increment',
      payload: {
        platform,
        viewer: {
          platform,
          platformUserId: 'tt-user-101',
          displayName: 'Fixture Streaker',
          username: 'fixturestreak',
        },
        gift: {
          id: 'gift-rose',
          name: 'Rose',
          count: 3,
          repeatId: 'repeat-rose-1',
          streakId: 'streak-rose-1',
          isStreakFinal: false,
        },
        rawPlatformEventType: 'gift',
        raw: {
          repeatId: 'repeat-rose-1',
          streakId: 'streak-rose-1',
          isRepeatEnd: false,
        },
      },
    },
  },
  {
    name: 'gift.streak.final',
    description: 'TikTok streak final event with final flag preserved',
    event: {
      type: 'intake.viewer.gift',
      upstreamEventId: 'fixture-gift-streak-final',
      payload: {
        platform,
        viewer: {
          platform,
          platformUserId: 'tt-user-101',
          displayName: 'Fixture Streaker',
          username: 'fixturestreak',
        },
        gift: {
          id: 'gift-rose',
          name: 'Rose',
          count: 5,
          repeatId: 'repeat-rose-1',
          streakId: 'streak-rose-1',
          isStreakFinal: true,
        },
        rawPlatformEventType: 'gift',
        raw: {
          repeatId: 'repeat-rose-1',
          streakId: 'streak-rose-1',
          isRepeatEnd: true,
        },
      },
    },
  },
  {
    name: 'message.basic',
    description: 'Single TikTok comment event',
    event: {
      type: 'intake.viewer.message',
      upstreamEventId: 'fixture-message-basic',
      payload: {
        platform,
        viewer: {
          platform,
          platformUserId: 'tt-user-102',
          displayName: 'Fixture Commenter',
          username: 'fixturecomment',
        },
        message: {
          text: 'This setup looks wild',
        },
        rawPlatformEventType: 'comment',
        raw: {
          comment: 'This setup looks wild',
        },
      },
    },
  },
  {
    name: 'follow.basic',
    description: 'Single TikTok follow event',
    event: {
      type: 'intake.viewer.follow',
      upstreamEventId: 'fixture-follow-basic',
      payload: {
        platform,
        viewer: {
          platform,
          platformUserId: 'tt-user-103',
          displayName: 'Fixture Follower',
          username: 'fixturefollow',
        },
        follow: {
          count: 1,
        },
        rawPlatformEventType: 'follow',
        raw: {
          event: 'follow',
        },
      },
    },
  },
  {
    name: 'like.burst',
    description: 'Aggregated TikTok like burst',
    event: {
      type: 'intake.viewer.like',
      upstreamEventId: 'fixture-like-burst',
      payload: {
        platform,
        viewer: {
          platform,
          platformUserId: 'tt-user-104',
          displayName: 'Fixture Liker',
          username: 'fixturelike',
        },
        like: {
          count: 250,
          totalCount: 12500,
        },
        rawPlatformEventType: 'like',
        raw: {
          burst: 250,
          total: 12500,
        },
      },
    },
  },
  {
    name: 'share.basic',
    description: 'TikTok share event',
    event: {
      type: 'intake.viewer.share',
      upstreamEventId: 'fixture-share-basic',
      payload: {
        platform,
        viewer: {
          platform,
          platformUserId: 'tt-user-105',
          displayName: 'Fixture Sharer',
          username: 'fixtureshare',
        },
        share: {
          count: 1,
          target: 'friend',
        },
        rawPlatformEventType: 'share',
        raw: {
          target: 'friend',
        },
      },
    },
  },
] as const;

export function getTikTokFixture(name: string): TikTokFixtureDefinition | null {
  return TIKTOK_FIXTURES.find((fixture) => fixture.name === name) ?? null;
}

export function listTikTokFixtures(): readonly TikTokFixtureDefinition[] {
  return TIKTOK_FIXTURES;
}
