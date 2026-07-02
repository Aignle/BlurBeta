/** Domain types shared between engine + agent + modules. */

export type UnixSeconds = number;

export interface User {
  id: number;
  twitchUserId: string | null;
  twitchLogin: string;       // lowercase
  displayName: string | null;
  isSubscriber: boolean;
  lastSeenAt: UnixSeconds | null;
  createdAt: UnixSeconds;
}

export interface StreamSession {
  id: number;
  startedAt: UnixSeconds;
  endedAt: UnixSeconds | null;
  notes: string | null;
}

export type NominationStatus =
  | 'voting'
  | 'queued'
  | 'ready'
  | 'rejected'
  | 'disabled'
  | 'superseded';

export interface WalkonNomination {
  id: number;
  targetUserId: number;
  nominatorUserId: number;
  songTitle: string;
  artist: string | null;
  link: string;
  clipStartSeconds: number;
  clipEndSeconds: number;
  reason: string | null;
  status: NominationStatus;
  yesVotes: number;
  noVotes: number;
  rejectedReason: string | null;
  audioFilename: string | null;
  createdAt: UnixSeconds;
  updatedAt: UnixSeconds;
}

export interface WalkonVote {
  nominationId: number;
  voterUserId: number;
  vote: 1 | -1;
  createdAt: UnixSeconds;
}

export interface WalkonReadySong {
  targetUserId: number;
  nominationId: number;
  audioFilename: string;
  enabled: boolean;
  updatedAt: UnixSeconds;
}

export interface WalkonPlayed {
  id: number;
  sessionId: number;
  targetUserId: number;
  nominationId: number | null;
  playedAt: UnixSeconds;
}

export interface EventLogEntry {
  id: number;
  ts: UnixSeconds;
  level: 'debug' | 'info' | 'warn' | 'error';
  module: string;
  event: string;
  dataJson: string | null;
  actorUserId: number | null;
}

/** A single chat message normalized away from tmi.js' shape. */
export interface ChatMessage {
  channel: string;
  user: {
    id: string | undefined;
    login: string;             // lowercase
    displayName: string | undefined;
    isSubscriber: boolean;
    isMod: boolean;
    isBroadcaster: boolean;
  };
  text: string;
  raw: unknown;                // original tmi.js userstate, kept for debugging
  receivedAt: UnixSeconds;
}
