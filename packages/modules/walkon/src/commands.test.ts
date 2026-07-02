import { describe, expect, it } from 'vitest';
import { parseVoteCommandArgs } from './commands.js';

describe('parseVoteCommandArgs', () => {
  it('parses yes votes', () => {
    expect(parseVoteCommandArgs('@target_user yes')).toEqual({
      targetLogin: '@target_user',
      yes: true,
    });
  });

  it('parses no votes case-insensitively', () => {
    expect(parseVoteCommandArgs('target_user NO')).toEqual({
      targetLogin: 'target_user',
      yes: false,
    });
  });

  it('rejects malformed input', () => {
    expect(parseVoteCommandArgs('')).toBeNull();
    expect(parseVoteCommandArgs('@target_user maybe')).toBeNull();
    expect(parseVoteCommandArgs('@target_user yes extra')).toBeNull();
  });
});
