import { numberedSessions } from '@/lib/sessionSort';
import { describe, it, expect } from 'vitest';
import { recentRailIds } from './useSessionStrip';
import type { Session } from '@/types/session';

const NOW = 1_794_722_740_000;
const session = (sessionId: string, over: Partial<Session> = {}): Session => ({
  sessionId,
  status: 'working',
  events: [{ type: 'PreToolUse', timestamp: NOW - 60_000, detail: '' }],
  ...over,
} as Session);

describe('recentRailIds (the session rail\'s Active now frame)', () => {
  it('never lists an AI popup session: it belongs to its popup, and closing the popup must leave no card', () => {
    const sessions = new Map([
      ['main', session('main')],
      ['vocab-float', session('vocab-float', { isFloating: true, isFork: true, originSessionId: 'main' })],
    ]);
    expect(recentRailIds(sessions, NOW)).toEqual(['main']);
  });

  // Jan 2 2027: the room frames and the numbers still counted it, so a popup showed as a card and #3 here was #2 on the board.
  it('gives an AI popup no card and no number anywhere in the rail', () => {
    const numbered = numberedSessions([session('popup', { isFloating: true, isFork: true, originSessionId: 'main', title: 'A' }), session('main', { title: 'B' })]);
    expect(numbered.map((s) => s.sessionId)).toEqual(['main']);
  });

  it('leaves out ended sessions, as before', () => {
    const sessions = new Map([['gone', session('gone', { status: 'ended' })]]);
    expect(recentRailIds(sessions, NOW)).toEqual([]);
  });

  it('leaves out quiet sessions and the ones put down today', () => {
    const sessions = new Map([['a', session('a')], ['b', session('b')], ['quiet', session('quiet', { status: 'waiting' })]]);
    expect(recentRailIds(sessions, NOW)).toEqual(['a', 'b']);
    expect(recentRailIds(sessions, NOW, ['a'])).toEqual(['b']);
  });
});
