import { describe, expect, it } from 'vitest';
import { inspectAudioCommandReadiness } from './audio-command.js';

describe('inspectAudioCommandReadiness', () => {
  it('reports missing binaries clearly', () => {
    const result = inspectAudioCommandReadiness('ffplay -nodisp', {
      Path: 'C:\\Nope',
      PATHEXT: '.EXE;.CMD',
    });

    expect(result.binary).toBe('ffplay');
    expect(result.available).toBe(false);
    expect(result.message).toContain('not found');
  });
});
