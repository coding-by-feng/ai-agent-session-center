import { describe, it, expect } from 'vitest';
import { SessionMirror } from './sessionMirror';
import type { SessionPatch } from './sessionPatch';

const s = (over: Record<string, unknown> = {}) => ({ sessionId: 's1', status: 'working', toolLog: [{ tool: 'A' }], ...over });
const patch = (over: Partial<SessionPatch>): SessionPatch => ({ type: 'session_patch', sessionId: 's1', base: 1, rev: 2, ...over });

describe('SessionMirror', () => {
  it('passes a snapshot and a whole update through untouched', () => {
    const mirror = new SessionMirror();
    const snapshot = { type: 'snapshot', sessions: { s1: s() }, teams: {}, seq: 1, revs: { s1: 1 } };
    expect(mirror.take(snapshot)).toEqual({ message: snapshot });
    const update = { type: 'session_update', session: s({ status: 'idle' }), rev: 2 };
    expect(mirror.take(update)).toEqual({ message: update });
  });

  it('turns a patch into the whole session update the rest of the page expects', () => {
    const mirror = new SessionMirror();
    mirror.take({ type: 'snapshot', sessions: { s1: s() }, teams: {}, seq: 1, revs: { s1: 1 } });
    const out = mirror.take(patch({ set: { status: 'waiting' }, splice: { toolLog: { drop: 0, keep: 1, push: [{ tool: 'B' }] } }, team: { id: 't' } }));
    expect(out).toEqual({
      message: { type: 'session_update', session: s({ status: 'waiting', toolLog: [{ tool: 'A' }, { tool: 'B' }] }), team: { id: 't' } },
    });
    // The next patch builds on that one.
    const next = mirror.take(patch({ base: 2, rev: 3, set: { status: 'idle' } }));
    expect((next.message as { session: { status: string; toolLog: unknown[] } }).session).toMatchObject({ status: 'idle', toolLog: [{ tool: 'A' }, { tool: 'B' }] });
  });

  it('drops a patch it cannot apply and asks for the session once', () => {
    const mirror = new SessionMirror();
    mirror.take({ type: 'snapshot', sessions: { s1: s() }, teams: {}, seq: 1, revs: { s1: 1 } });
    expect(mirror.take(patch({ base: 5, rev: 6 }))).toEqual({ message: null, resync: 's1' });
    expect(mirror.take(patch({ base: 6, rev: 7 }))).toEqual({ message: null }); // already asked
    // The whole copy arrives: patches apply again, and a later gap may ask again.
    mirror.take({ type: 'session_update', session: s({ status: 'idle' }), rev: 7 });
    expect(mirror.take(patch({ base: 7, rev: 8, set: { status: 'working' } })).message).toMatchObject({ type: 'session_update' });
    expect(mirror.take(patch({ base: 20, rev: 21 }))).toEqual({ message: null, resync: 's1' });
  });

  // The server may not answer (it sends no whole copy while megabytes wait for this device, and at most one
  // a second per session). Asking once and never again would leave the card frozen.
  it('asks again when no whole copy came within a few seconds', () => {
    let now = 1_000_000;
    const mirror = new SessionMirror(() => now);
    mirror.take({ type: 'snapshot', sessions: { s1: s() }, teams: {}, seq: 1, revs: { s1: 1 } });
    expect(mirror.take(patch({ base: 5, rev: 6 })).resync).toBe('s1');
    now += 2000;
    expect(mirror.take(patch({ base: 6, rev: 7 })).resync).toBeUndefined();
    now += 4000;
    expect(mirror.take(patch({ base: 7, rev: 8 })).resync).toBe('s1');
  });

  it('asks for a session it has never held', () => {
    const mirror = new SessionMirror();
    expect(mirror.take(patch({ sessionId: 'unknown' }))).toEqual({ message: null, resync: 'unknown' });
  });

  it('holds nothing from a server that sends no revisions (an older server)', () => {
    const mirror = new SessionMirror();
    mirror.take({ type: 'snapshot', sessions: { s1: s() }, teams: {}, seq: 1 });
    mirror.take({ type: 'session_update', session: s() });
    expect(mirror.take(patch({ base: 1 }))).toEqual({ message: null, resync: 's1' });
  });

  it('starts over at each snapshot, and forgets removed and re-keyed sessions', () => {
    const mirror = new SessionMirror();
    mirror.take({ type: 'snapshot', sessions: { s1: s(), s2: s({ sessionId: 's2' }) }, teams: {}, seq: 1, revs: { s1: 1, s2: 1 } });
    mirror.take({ type: 'session_removed', sessionId: 's2' });
    expect(mirror.take(patch({ sessionId: 's2' })).resync).toBe('s2');
    mirror.take({ type: 'session_update', session: s({ sessionId: 's9', replacesId: 's1' }), rev: 1 });
    expect(mirror.take(patch({ sessionId: 's1' })).resync).toBe('s1');
    mirror.take({ type: 'snapshot', sessions: {}, teams: {}, seq: 2, revs: {} });
    expect(mirror.take(patch({ sessionId: 's9' })).resync).toBe('s9');
  });

  it('is not disturbed when the page changes the session object it was handed', () => {
    const mirror = new SessionMirror();
    mirror.take({ type: 'snapshot', sessions: { s1: s() }, teams: {}, seq: 1, revs: { s1: 1 } });
    const first = mirror.take(patch({ set: { status: 'waiting' } })).message as { session: Record<string, unknown> };
    first.session.status = 'tampered';
    first.session.extra = true;
    const second = mirror.take(patch({ base: 2, rev: 3, set: { title: 'x' } })).message as { session: Record<string, unknown> };
    expect(second.session).toEqual(s({ status: 'waiting', title: 'x' }));
  });

  it('passes every other message through', () => {
    const mirror = new SessionMirror();
    const other = { type: 'presence_update', devices: [] };
    expect(mirror.take(other)).toEqual({ message: other });
    expect(mirror.take(null)).toEqual({ message: null });
  });
});
