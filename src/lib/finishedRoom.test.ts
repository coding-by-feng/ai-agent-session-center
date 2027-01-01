import { describe, expect, it } from 'vitest';
import { pickFinished } from './finishedRoom';
import type { NotificationRecord } from '@/types/notification';
import type { Session } from '@/types/session';

const NOW = Date.now();
const make = (sessionId: string, over: Partial<Session> = {}): Session => ({
  sessionId, title: sessionId, status: 'waiting', startedAt: 1, lastActivityAt: NOW, events: [], promptHistory: [], ...over,
} as unknown as Session);
const finish = (sessionId: string, raisedAt: number, over: Partial<NotificationRecord> = {}): NotificationRecord => ({
  id: `n-${sessionId}`, key: `|${sessionId}|finished`, kind: 'finished', sessionId, computerId: null, computer: null, title: sessionId,
  detail: '', raisedAt, endedAt: null, dismissedAt: null, alertId: null, ...over,
} as unknown as NotificationRecord);

describe('pickFinished — the Finished room', () => {
  it('lists the sessions with a finish nobody has seen, newest finish first', () => {
    expect(pickFinished([make('a'), make('b'), make('c')], [finish('a', 1), finish('b', 2)])).toEqual(['b', 'a']);
  });

  it('keeps one the Mac has let go idle since', () => {
    expect(pickFinished([make('a', { status: 'idle' })], [finish('a', 1)])).toEqual(['a']);
  });

  it('leaves out one seen on any device', () => {
    expect(pickFinished([make('a'), make('b')], [finish('a', 1, { endedAt: 5 }), finish('b', 2, { dismissedAt: 5 })])).toEqual([]);
  });

  it('leaves out the session on screen', () => {
    expect(pickFinished([make('a'), make('b')], [finish('a', 1), finish('b', 2)], 'b')).toEqual(['a']);
  });

  it.each([
    ['works again', { status: 'working' }],
    ['ended', { status: 'ended' }],
    ['asks to proceed', { pendingProceedAt: NOW }],
    ['compacts', { compacting: { since: NOW } }],
  ])('leaves out one that %s', (_, over) => {
    expect(pickFinished([make('a', over as Partial<Session>)], [finish('a', 1)])).toEqual([]);
  });

  it('takes one over from Active now when its compaction is too old to count', () => {
    const s = make('a', { compacting: { since: NOW } } as Partial<Session>);
    expect(pickFinished([s], [finish('a', 1)], null, NOW)).toEqual([]);
    expect(pickFinished([s], [finish('a', 1)], null, NOW + 3 * 3_600_000)).toEqual(['a']);
  });

  it("never takes another computer's finish, or a wait, for this one's", () => {
    expect(pickFinished([make('a')], [finish('a', 1, { computerId: 'mac-2' })])).toEqual([]);
    expect(pickFinished([make('a')], [finish('a', 1, { kind: 'approval' })])).toEqual([]);
  });
});
