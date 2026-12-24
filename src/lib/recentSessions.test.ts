import { describe, it, expect } from 'vitest';
import {
  recencyOf,
  lastPromptAt,
  lastWorkAt,
  lastWorkEventAt,
  sortByRecentWork,
  createdAtOf,
  orderRecent,
} from './recentSessions';
import type { Session } from '@/types/session';

const NOW = 1_800_000_000_000;
const MIN = 60_000;

const ev = (type: string, minutesAgo: number) => ({ type, timestamp: NOW - minutesAgo * MIN, detail: '' });
const prompt = (minutesAgo: number, text = 'do it') => ({ text, timestamp: NOW - minutesAgo * MIN });

function make(over: Partial<Session> = {}): Session {
  return {
    sessionId: over.sessionId ?? 's1',
    title: over.title ?? 'Session',
    projectName: 'agent-manager',
    status: over.status ?? 'idle',
    startedAt: NOW - 120 * MIN,
    lastActivityAt: NOW,
    events: [],
    promptHistory: [],
    ...over,
  } as Session;
}

describe('recencyOf', () => {
  it('is the time of the last work for a session that finished a turn', () => {
    const s = make({
      status: 'idle',
      events: [ev('UserPromptSubmit', 12), ev('PreToolUse', 11), ev('Stop', 5)],
      promptHistory: [prompt(12)],
    });
    expect(recencyOf(s, NOW)).toBe(NOW - 5 * MIN);
  });

  it('keeps an old session ranked by its old work: no time window any more', () => {
    const s = make({ events: [ev('UserPromptSubmit', 50), ev('Stop', 40)], promptHistory: [prompt(50)] });
    expect(recencyOf(s, NOW)).toBe(NOW - 40 * MIN);
  });

  it('ranks a restored session by its real prompts, never by the SessionStart a restore gives it', () => {
    // The trap this module exists for: each SessionStart stamps lastActivityAt = now.
    const restored = make({
      lastActivityAt: NOW,
      events: [ev('SessionStart', 0)],
      promptHistory: [prompt(600, 'from before the restart')],
    });
    expect(recencyOf(restored, NOW)).toBe(NOW - 600 * MIN);
  });

  it('counts a running turn as now, even with no fresh events', () => {
    // At Low hook density a turn emits nothing between its prompt and its Stop.
    for (const status of ['prompting', 'working', 'approval', 'input'] as const) {
      const s = make({ status, events: [ev('UserPromptSubmit', 90)], promptHistory: [prompt(90)] });
      expect(recencyOf(s, NOW), status).toBe(NOW);
    }
  });

  it('is 0 for an ended session', () => {
    expect(recencyOf(make({ status: 'ended', events: [ev('Stop', 1)], promptHistory: [prompt(2)] }), NOW)).toBe(0);
  });

  it('does not count app-internal markers or session start/end as work', () => {
    const markers = ['SessionStart', 'SessionEnd', 'ServerRestart', 'AutoRevived', 'TerminalCreated',
      'ResumeRequested', 'ResumeNewTerminal', 'SessionDiscovered'];
    expect(recencyOf(make({ events: markers.map((m) => ev(m, 1)) }), NOW)).toBe(0);
  });

  it('tolerates thin sessions with no events or prompt history', () => {
    const thin = { ...make(), events: undefined, promptHistory: undefined } as unknown as Session;
    expect(recencyOf(thin, NOW)).toBe(0);
    expect(lastWorkAt(thin)).toBe(0);
    expect(lastPromptAt(thin)).toBe(0);
  });
});

describe('lastWorkEventAt — the newest work hook event, never a prompt', () => {
  it('is the time of the newest work event', () => {
    const session = make({ events: [ev('PreToolUse', 30), ev('Stop', 12), ev('Notification', 11)] });
    expect(lastWorkEventAt(session)).toBe(NOW - 11 * MIN);
  });

  it('ignores a prompt, even a newer one: a prompt is not a work event', () => {
    const session = make({ events: [ev('Stop', 40)], promptHistory: [prompt(5)] });
    expect(lastWorkEventAt(session)).toBe(NOW - 40 * MIN);
    expect(lastWorkAt(session)).toBe(NOW - 5 * MIN);
  });

  it('is 0 for a restored session: its prompts came back from the database but its events started over', () => {
    const restored = make({
      events: [ev('TerminalCreated', 1), ev('SessionStart', 1)],
      promptHistory: [prompt(180)],
    });
    expect(lastWorkEventAt(restored)).toBe(0);
    // RECENT still reads the prompt, as it always did
    expect(lastWorkAt(restored)).toBe(NOW - 180 * MIN);
  });

  it('skips app-internal markers and session start/end', () => {
    const session = make({ events: [ev('Stop', 20), ev('ServerRestart', 3), ev('AutoRevived', 2), ev('SessionEnd', 1)] });
    expect(lastWorkEventAt(session)).toBe(NOW - 20 * MIN);
  });

  it('is 0 for a thin session with no events at all', () => {
    expect(lastWorkEventAt({ sessionId: 'x', status: 'idle' })).toBe(0);
    expect(lastWorkEventAt(make({ events: null as never }))).toBe(0);
  });
});

describe('sortByRecentWork (the Switch Session overlay, Nov 25 2026)', () => {
  it('lists every session by its last work, a running turn first and a pinned one not lifted', () => {
    const pinned = make({ sessionId: 'pin', title: 'Pin', pinned: true, pinOrder: 0, promptHistory: [prompt(300)] });
    const recent = make({ sessionId: 'recent', title: 'Recent', events: [ev('Stop', 2)] });
    const older = make({ sessionId: 'older', title: 'Older', promptHistory: [prompt(30)] });
    const running = make({ sessionId: 'run', title: 'Run', status: 'working', promptHistory: [prompt(500)] });
    const never = make({ sessionId: 'never', title: 'Never' });
    expect(sortByRecentWork([pinned, never, older, running, recent], NOW).map((s) => s.sessionId))
      .toEqual(['run', 'recent', 'older', 'pin', 'never']);
  });

  it('ignores the SessionStart a restore stamps on every card', () => {
    const restored = make({ sessionId: 'restored', title: 'A', lastActivityAt: NOW, events: [ev('SessionStart', 0)], promptHistory: [prompt(60)] });
    const worked = make({ sessionId: 'worked', title: 'B', lastActivityAt: NOW - 50 * MIN, promptHistory: [prompt(5)] });
    expect(sortByRecentWork([restored, worked], NOW).map((s) => s.sessionId)).toEqual(['worked', 'restored']);
  });

  it('keeps two running sessions in the order of their last work, so they hold still', () => {
    const a = make({ sessionId: 'a', title: 'A', status: 'working', events: [ev('PreToolUse', 1)] });
    const b = make({ sessionId: 'b', title: 'B', status: 'working', events: [ev('PreToolUse', 3)] });
    expect(sortByRecentWork([b, a], NOW).map((s) => s.sessionId)).toEqual(['a', 'b']);
  });

  it('returns a new array and keeps every session', () => {
    const list = [make({ sessionId: 'x' }), make({ sessionId: 'y' })];
    const sorted = sortByRecentWork(list, NOW);
    expect(sorted).not.toBe(list);
    expect(sorted).toHaveLength(2);
  });
});

describe('RECENT’s Created order (Dec 18 2026)', () => {
  it('a restored session keeps its real age: its first prompt beats the restart-stamped startedAt', () => {
    const restored = make({ startedAt: NOW - 1 * MIN, promptHistory: [prompt(300), prompt(10)] });
    expect(createdAtOf(restored)).toBe(NOW - 300 * MIN);
    const fresh = make({ startedAt: NOW - 5 * MIN, promptHistory: [] });
    expect(createdAtOf(fresh)).toBe(NOW - 5 * MIN);
    // A startedAt older than the first prompt wins (a session that wasn't restored).
    expect(createdAtOf(make({ startedAt: NOW - 60 * MIN, promptHistory: [prompt(30)] }))).toBe(NOW - 60 * MIN);
  });

  it('orders the same sessions newest created first, and Active keeps the order given', () => {
    const old = make({ sessionId: 'old', title: 'Old', startedAt: NOW - 1 * MIN, promptHistory: [prompt(500)], status: 'working' });
    const mid = make({ sessionId: 'mid', title: 'Mid', startedAt: NOW - 90 * MIN, promptHistory: [prompt(80)] });
    const young = make({ sessionId: 'young', title: 'Young', startedAt: NOW - 20 * MIN, promptHistory: [prompt(15)] });
    const picked = [old, young, mid];
    expect(orderRecent(picked, 'active').map((s) => s.sessionId)).toEqual(['old', 'young', 'mid']);
    expect(orderRecent(picked, 'created').map((s) => s.sessionId)).toEqual(['young', 'mid', 'old']);
    expect(orderRecent(picked, 'created')).not.toBe(picked);
  });

  it('ties break by title, then id, so the order is total', () => {
    const a = make({ sessionId: 'b', title: 'Same', startedAt: NOW - 10 * MIN });
    const b = make({ sessionId: 'a', title: 'Same', startedAt: NOW - 10 * MIN });
    const c = make({ sessionId: 'c', title: 'Alpha', startedAt: NOW - 10 * MIN });
    expect(orderRecent([a, b, c], 'created').map((s) => s.sessionId)).toEqual(['c', 'a', 'b']);
  });
});
