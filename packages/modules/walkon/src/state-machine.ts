import type { NominationStatus } from '@sie/shared';

/**
 * Single source of truth for legal state transitions on a walk-on nomination.
 * Service code calls `assertTransition` before any UPDATE on `walkon_nominations`.
 */

const TRANSITIONS: Record<NominationStatus, readonly NominationStatus[]> = {
  voting:     ['queued', 'rejected'],
  queued:     ['ready', 'rejected'],
  ready:      ['disabled', 'superseded', 'rejected'],
  disabled:   ['ready', 'rejected'],          // re-enabling is a 'ready' transition for now
  rejected:   [],
  superseded: [],
};

export function canTransition(from: NominationStatus, to: NominationStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: NominationStatus, to: NominationStatus): void {
  if (!canTransition(from, to)) {
    throw new Error(`Illegal walk-on transition: ${from} -> ${to}`);
  }
}
