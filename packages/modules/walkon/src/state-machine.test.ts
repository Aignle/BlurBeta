import { describe, it, expect } from 'vitest';
import { canTransition, assertTransition } from './state-machine.js';

describe('walk-on state machine', () => {
  it('allows the happy path', () => {
    expect(canTransition('voting', 'queued')).toBe(true);
    expect(canTransition('queued', 'ready')).toBe(true);
    expect(canTransition('ready', 'superseded')).toBe(true);
  });
  it('blocks illegal transitions', () => {
    expect(canTransition('rejected', 'ready')).toBe(false);
    expect(canTransition('voting', 'ready')).toBe(false);
    expect(canTransition('superseded', 'ready')).toBe(false);
  });
  it('throws clearly', () => {
    expect(() => assertTransition('voting', 'ready')).toThrow(/voting -> ready/);
  });
});
