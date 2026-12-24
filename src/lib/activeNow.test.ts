import { describe, expect, it } from 'vitest';
import { isActiveNow, pickActiveNow } from './activeNow';
import type { Session } from '@/types/session';

const NOW = Date.now();
const MIN = 60_000;
const make = (sessionId: string, over: Partial<Session> = {}): Session => ({
  sessionId, title: sessionId, status: 'idle', startedAt: NOW - 120 * MIN, lastActivityAt: NOW, events: [], promptHistory: [], ...over,
} as unknown as Session);
const prompted = (minutesAgo: number) => ({ promptHistory: [{ text: 'go', timestamp: NOW - minutesAgo * MIN }] }) as Partial<Session>;
const ids = (list: Session[]) => list.map((s) => s.sessionId);

describe('isActiveNow', () => {
  it.each(['prompting', 'working', 'approval', 'input'] as const)('a session that is %s', (status) => {
    expect(isActiveNow(make('s', { status }))).toBe(true);
  });

  it.each(['idle', 'waiting', 'connecting', 'ended'] as const)('not one that is %s, however lately it worked', (status) => {
    expect(isActiveNow(make('s', { status, ...prompted(0) }))).toBe(false);
  });

  it('one that is busy or needs you though its status is quiet', () => {
    expect(isActiveNow(make('s', { status: 'waiting', compacting: { since: NOW } } as Partial<Session>))).toBe(true);
    expect(isActiveNow(make('s', { status: 'waiting', pendingProceedAt: NOW }))).toBe(true);
    expect(isActiveNow(make('s', { status: 'waiting', interruption: { kind: 'api', detectedAt: NOW } } as unknown as Partial<Session>))).toBe(true);
  });

  it('never one that ended, whatever it was left with', () => {
    expect(isActiveNow(make('s', { status: 'ended', pendingProceedAt: NOW }))).toBe(false);
  });
});

describe('pickActiveNow', () => {
  it('lists every active session, with no limit, and no quiet one', () => {
    const many = Array.from({ length: 25 }, (_, i) => make(`w${String(i).padStart(2, '0')}`, { status: 'working', ...prompted(i + 1) }));
    expect(pickActiveNow([...many, make('quiet', prompted(0))], NOW)).toHaveLength(25);
  });

  it('puts running turns first by their last prompt, so cards do not swap as tools run', () => {
    const tool = (minutesAgo: number) => [{ type: 'PostToolUse', timestamp: NOW - minutesAgo * MIN, detail: '' }];
    const a = make('a', { status: 'working', ...prompted(6), events: tool(0) });
    const b = make('b', { status: 'working', ...prompted(2), events: tool(1) });
    const owed = make('owed', { status: 'waiting', pendingProceedAt: NOW, ...prompted(1) });
    expect(ids(pickActiveNow([owed, a, b], NOW))).toEqual(['b', 'a', 'owed']);
  });

  it('keeps one that needs you with no work known, last', () => {
    const stopped = make('stopped', { status: 'waiting', interruption: { kind: 'api', detectedAt: NOW } } as unknown as Partial<Session>);
    expect(ids(pickActiveNow([stopped, make('w', { status: 'working' })], NOW))).toEqual(['w', 'stopped']);
  });

  it('by created: the newest session first; the list it was given stays as it was', () => {
    const old = make('old', { status: 'working', startedAt: NOW - 90 * MIN });
    const young = make('young', { status: 'working', startedAt: NOW - 5 * MIN });
    const input = [old, young];
    expect(ids(pickActiveNow(input, NOW, 'created'))).toEqual(['young', 'old']);
    expect(ids(input)).toEqual(['old', 'young']);
  });

  it('breaks ties by title, then id', () => {
    const w = (id: string, title: string) => make(id, { status: 'working', title });
    expect(ids(pickActiveNow([w('2', 'Same'), w('1', 'Same'), w('3', 'Alpha')], NOW))).toEqual(['3', '1', '2']);
  });
});
