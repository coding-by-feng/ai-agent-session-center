import { describe, expect, it } from 'vitest';
import { HOME_MS, JOIN_MS, nextBusy, type BusySession } from './busy';

const s = (id: string, busy: boolean, over: Partial<BusySession> = {}): BusySession => ({ id, busy, done: false, ...over });
const working = (state: ReturnType<typeof nextBusy>) => [...state.entries].filter(([, e]) => e.working).map(([id]) => id);

describe('nextBusy', () => {
  it('has whoever is busy at work when the office opens', () => {
    expect(working(nextBusy(null, [s('a', true), s('b', false)], 0))).toEqual(['a']);
    // The view can be up before the sessions are.
    expect(working(nextBusy(nextBusy(null, [], 0), [s('a', true)], 5))).toEqual(['a']);
  });
  it('sends a session to work only after a moment, and says when', () => {
    const open = nextBusy(null, [s('a', false)], 0);
    const started = nextBusy(open, [s('a', true)], 1000);
    expect(working(started)).toEqual([]);
    expect(started.nextAt).toBe(1000 + JOIN_MS);
    expect(working(nextBusy(started, [s('a', true)], 1000 + JOIN_MS))).toEqual(['a']);
  });
  it('does not move for a quick reply', () => {
    const started = nextBusy(nextBusy(null, [s('a', false)], 0), [s('a', true)], 1000);
    const over = nextBusy(started, [s('a', false, { done: true })], 2000);
    expect(over.nextAt).toBeNull();
    expect(working(nextBusy(over, [s('a', false, { done: true })], 60_000))).toEqual([]);
  });
  it('sends it home a little after its turn, not between two turns', () => {
    const open = nextBusy(null, [s('a', true)], 0);
    const done = nextBusy(open, [s('a', false, { done: true })], 100);
    expect(working(done)).toEqual(['a']);
    const again = nextBusy(done, [s('a', true)], 5000);
    expect(working(nextBusy(again, [s('a', true)], 100 + HOME_MS))).toEqual(['a']);
    expect(working(nextBusy(done, [s('a', false, { done: true })], 100 + HOME_MS))).toEqual([]);
  });
  it('starts a session that comes later at home', () => {
    expect(working(nextBusy(nextBusy(null, [s('a', false)], 0), [s('a', false), s('new', true)], 10))).toEqual([]);
  });
  it('keeps the place of a session that only changed its id', () => {
    expect(working(nextBusy(nextBusy(null, [s('a', true)], 0), [s('b', true, { replaces: 'a' })], 10))).toEqual(['b']);
  });
  it('leaves a finished one at the front of its room while it starts anew', () => {
    const done = nextBusy(null, [s('a', false, { done: true })], 0);
    expect(nextBusy(done, [s('a', true)], 10).entries.get('a')?.front).toBe(true);
    expect(nextBusy(done, [s('a', false)], 10).entries.get('a')?.front).toBe(false);
  });
  it('gives the same state back when nothing changed', () => {
    const open = nextBusy(null, [s('a', true)], 0);
    expect(nextBusy(open, [s('a', true)], 50)).toBe(open);
  });
});
