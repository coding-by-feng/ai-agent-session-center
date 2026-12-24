// callFocusTree.test.ts — the focus panel's groups (Dec 24 2026, voice-ui-spec Part 5): In a call, then Pinned, each
// with all its descendant sessions; deeper than level 3 folded into "+N more"; each session once.
import { describe, expect, it } from 'vitest';
import type { Session } from '@/types';
import type { DesktopCall } from '@/stores/voiceCallStore';
import { buildFocusGroups, FOCUS_FOLD_DEPTH, FOCUS_FINISHED_KEPT } from './callFocusTree';

const s = (id: string, over: Partial<Session> = {}): Session =>
  ({ sessionId: id, title: id, status: 'idle', lastActivityAt: 1, events: [], promptHistory: [], ...over }) as unknown as Session;
const child = (id: string, parent: string, over: Partial<Session> = {}) => s(id, { openedBy: { sessionId: parent, centralId: null } as never, ...over });
const call = (key: string, sessionId: string | null, over: Partial<DesktopCall> = {}): DesktopCall => ({
  key, callId: key, target: { sessionId, title: sessionId ?? 'AASC' }, phase: 'live', message: null, muted: false, paused: false,
  pausedAt: null, startedAt: 0, lines: [], sessionState: null, waiting: null, centralId: null, added: [], endedAt: null,
  panelClosed: false, changedAt: 0, ...over,
});
const map = (list: Session[]) => new Map(list.map((x) => [x.sessionId, x]));
const ids = (rows: { type: string; session?: Session; count?: number }[]) =>
  rows.map((r) => (r.type === 'session' ? r.session!.sessionId : `+${r.count}`));

describe('buildFocusGroups', () => {
  it('calls first (the live one first), then pinned sessions not in a call; ended calls are not listed', () => {
    const sessions = map([s('a'), s('b'), s('p1', { pinned: true }), s('p2', { pinned: true }), s('x', { pinned: true, status: 'ended' })]);
    const calls = { k1: call('k1', 'a', { paused: true }), k2: call('k2', 'b'), k3: call('k3', 'p2', { phase: 'ended' }) };
    const g = buildFocusGroups({ sessions, calls, cardOfCentral: () => undefined, expanded: new Set() });
    expect(g.inCall.map((e) => e.sessionId)).toEqual(['b', 'a']);
    expect(g.pinned.map((e) => e.sessionId)).toEqual(['p1', 'p2']);
  });

  it('carries every descendant, any depth, folding below level 3 into "+N more" until expanded', () => {
    const sessions = map([s('a'), child('c1', 'a'), child('c2', 'c1'), child('c3', 'c2'), child('c4', 'c3'), child('c5', 'c4')]);
    const calls = { k: call('k', 'a') };
    const folded = buildFocusGroups({ sessions, calls, cardOfCentral: () => undefined, expanded: new Set() });
    expect(FOCUS_FOLD_DEPTH).toBe(3);
    expect(ids(folded.inCall[0].rows)).toEqual(['c1', 'c2', 'c3', '+2']);
    expect(folded.inCall[0].rows[3]).toMatchObject({ type: 'more', parentId: 'c3', depth: 4 });
    const open = buildFocusGroups({ sessions, calls, cardOfCentral: () => undefined, expanded: new Set(['c3']) });
    expect(ids(open.inCall[0].rows)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5']);
    expect(open.inCall[0].rows.map((r) => r.depth)).toEqual([1, 2, 3, 4, 5]);
  });

  it('lists each session once: in a call over pinned over a descendant', () => {
    const sessions = map([s('a'), child('p', 'a', { pinned: true }), child('b', 'a'), child('d', 'p')]);
    const calls = { k1: call('k1', 'a'), k2: call('k2', 'b') };
    const g = buildFocusGroups({ sessions, calls, cardOfCentral: () => undefined, expanded: new Set() });
    expect(g.inCall.map((e) => e.sessionId)).toEqual(['a', 'b']);
    expect(ids(g.inCall[0].rows)).toEqual([]);
    expect(g.pinned.map((e) => e.sessionId)).toEqual(['p']);
    expect(ids(g.pinned[0].rows)).toEqual(['d']);
  });

  it('dims finished descendants and keeps the newest five per tree, counting the rest', () => {
    const done = Array.from({ length: 7 }, (_v, i) => child(`f${i}`, 'a', { status: 'ended', lastActivityAt: i }));
    const sessions = map([s('a'), child('w', 'a', { status: 'working' }), ...done]);
    const g = buildFocusGroups({ sessions, calls: { k: call('k', 'a') }, cardOfCentral: () => undefined, expanded: new Set() });
    const rows = g.inCall[0].rows.filter((r) => r.type === 'session');
    expect(FOCUS_FINISHED_KEPT).toBe(5);
    expect(rows.map((r) => r.session.sessionId)).toEqual(['w', 'f6', 'f5', 'f4', 'f3', 'f2']);
    expect(rows.filter((r) => r.dimmed).length).toBe(5);
    expect(g.inCall[0].hiddenFinished).toBe(2);
  });

  // Code review (Dec 24 2026): a hidden finished child hid its running children too, counting them as finished.
  it('a running session under a hidden finished one still shows, in the finished one’s place', () => {
    const done = Array.from({ length: 6 }, (_v, i) => child(`f${i}`, 'a', { status: 'ended', lastActivityAt: 10 + i }));
    // f0 is the oldest finished, so it is hidden; its child still works, and its grandchild is finished and old.
    const sessions = map([s('a'), ...done, child('run', 'f0', { status: 'working' }), child('old', 'run', { status: 'ended', lastActivityAt: 0 })]);
    const g = buildFocusGroups({ sessions, calls: { k: call('k', 'a') }, cardOfCentral: () => undefined, expanded: new Set() });
    const rows = g.inCall[0].rows.filter((r) => r.type === 'session');
    const run = rows.find((r) => r.session.sessionId === 'run');
    expect(run).toMatchObject({ depth: 1, dimmed: false });
    expect(rows.some((r) => r.session.sessionId === 'f0')).toBe(false);
    expect(rows.some((r) => r.session.sessionId === 'old')).toBe(false);
    expect(g.inCall[0].hiddenFinished).toBe(2); // f0 and old: never the running one
  });

  it('a Call AASC call stands on the answering central’s card, or alone with its title', () => {
    const sessions = map([s('g', { title: 'Global' })]);
    const named = buildFocusGroups({ sessions, calls: { k: call('k', null, { centralId: 'c1' }) }, cardOfCentral: (id) => (id === 'c1' ? 'g' : undefined), expanded: new Set() });
    expect(named.inCall[0]).toMatchObject({ sessionId: 'g', title: 'Global' });
    const alone = buildFocusGroups({ sessions, calls: { k: call('k', null) }, cardOfCentral: () => undefined, expanded: new Set() });
    expect(alone.inCall[0]).toMatchObject({ sessionId: null, title: 'AASC', rows: [] });
  });
});
