/**
 * Tiny typed event bus. Modules subscribe to well-known events. The engine and
 * other modules publish them. We avoid Node's EventEmitter so we get types.
 */

import type {
  ChatMessage,
  IntakeViewerFollowEvent,
  IntakeViewerGiftEvent,
  IntakeViewerLikeEvent,
  IntakeViewerMessageEvent,
  IntakeViewerShareEvent,
  IntakeViewerSubscribeEvent,
} from '@sie/shared';

export interface CoreEvents {
  /** Any chat message we received from any source (Twitch for now). */
  'chat.message': ChatMessage;
  /** Normalized viewer intake events emitted by input connectors. */
  'intake.viewer.gift': IntakeViewerGiftEvent;
  'intake.viewer.message': IntakeViewerMessageEvent;
  'intake.viewer.follow': IntakeViewerFollowEvent;
  'intake.viewer.like': IntakeViewerLikeEvent;
  'intake.viewer.subscribe': IntakeViewerSubscribeEvent;
  'intake.viewer.share': IntakeViewerShareEvent;
  /** Stream session lifecycle. */
  'session.started': { sessionId: number; startedAt: number };
  'session.ended': { sessionId: number; endedAt: number };
  /** A user sent their first message of the current session. */
  'user.firstMessage': { sessionId: number; userId: number; login: string };
}

type Listener<T> = (payload: T) => void | Promise<void>;

export class EventBus<E extends object = CoreEvents> {
  private listeners = new Map<keyof E, Set<Listener<unknown>>>();

  on<K extends keyof E>(event: K, fn: Listener<E[K]>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(fn as Listener<unknown>);
    return () => set!.delete(fn as Listener<unknown>);
  }

  async emit<K extends keyof E>(event: K, payload: E[K]): Promise<void> {
    const set = this.listeners.get(event);
    if (!set) return;
    // Sequential to keep ordering deterministic; if you want parallelism, swap to Promise.all.
    for (const fn of set) {
      try {
        await fn(payload);
      } catch (err) {
        // Never let one bad listener kill the bus.
        // eslint-disable-next-line no-console
        console.error(`[event-bus] listener for ${String(event)} threw:`, err);
      }
    }
  }
}
