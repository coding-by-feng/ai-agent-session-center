// callPresence.test.ts — how a call shows on a session card, a rail row and the rail heading (Dec 24 2026,
// voice-ui-spec Parts 3 and 4).
import { describe, expect, it } from 'vitest';
import { DEFAULT_ALERT_CONFIG } from '@/lib/attention';
import type { DesktopCall } from '@/stores/voiceCallStore';
import {
  callMarkOf, callRowState, callSessionId, headingTone, railCalls, railCallRows, callCountBadge, sessionWaits, ENDED_ROW_MS, RAIL_CALLS_MAX_ROWS,
} from './callPresence';

const call = (over: Partial<DesktopCall> = {}): DesktopCall => ({
  key: 'k1', callId: 'c1', target: { sessionId: 's1', title: 'KTS' }, phase: 'live', message: null, muted: false, paused: false,
  pausedAt: null, startedAt: 0, lines: [], sessionState: null, waiting: null, centralId: null, added: [], endedAt: null,
  panelClosed: false, changedAt: 0, ...over,
});
const levels = DEFAULT_ALERT_CONFIG.levels;

describe('callMarkOf: the 📞 on a session card', () => {
  it('green while live, grey while paused', () => {
    expect(callMarkOf(call(), levels.normal)).toMatchObject({ tone: 'live', flash: false, label: 'On a call (live). Click to go to it.' });
    expect(callMarkOf(call({ paused: true }), levels.normal)).toMatchObject({ tone: 'paused', label: 'Call paused. Click to resume it.' });
  });

  it('waiting follows the alert level: Silent text only, Quiet and Normal amber, Loud and Urgent amber and flashing', () => {
    const waiting = call({ waiting: 'approval', paused: true });
    expect(callMarkOf(waiting, levels.silent)).toMatchObject({ tone: 'plain', flash: false });
    expect(callMarkOf(waiting, levels.quiet)).toMatchObject({ tone: 'waiting', flash: false });
    expect(callMarkOf(waiting, levels.normal)).toMatchObject({ tone: 'waiting', flash: false });
    expect(callMarkOf(waiting, levels.loud)).toMatchObject({ tone: 'waiting', flash: true });
    expect(callMarkOf(waiting, levels.urgent)).toMatchObject({ tone: 'waiting', flash: true });
    expect(callMarkOf(waiting, levels.normal).label).toBe('Call: needs your OK. Click to go to the call.');
    expect(callMarkOf(call({ waiting: 'input' }), levels.normal).label).toBe('Call: waiting for you. Click to go to the call.');
  });
});

describe('callSessionId: whose card carries the call', () => {
  it('a session call: its session; a Voice-central call: the answering central’s card', () => {
    expect(callSessionId(call(), () => undefined)).toBe('s1');
    const central = call({ target: { sessionId: null, title: 'AASC' }, centralId: 'g1' });
    expect(callSessionId(central, (id) => (id === 'g1' ? 'card-g1' : undefined))).toBe('card-g1');
    expect(callSessionId(call({ target: { sessionId: null, title: 'AASC' } }), () => 'x')).toBeNull();
  });
});

describe('callRowState: a CALLS row', () => {
  it('live time, paused minutes, waiting words, ended', () => {
    expect(callRowState(call({ startedAt: 0 }), 68_000)).toEqual({ kind: 'live', text: '● 1:08' });
    expect(callRowState(call({ paused: true, pausedAt: 0 }), 30_000)).toEqual({ kind: 'paused', text: '⏸ paused' });
    expect(callRowState(call({ paused: true, pausedAt: 0 }), 4 * 60_000 + 5)).toEqual({ kind: 'paused', text: '⏸ paused 4 min' });
    expect(callRowState(call({ waiting: 'approval' }), 0)).toEqual({ kind: 'approval', text: 'Needs your OK' });
    expect(callRowState(call({ waiting: 'input' }), 0)).toEqual({ kind: 'input', text: 'Waiting for you' });
    expect(callRowState(call({ phase: 'starting', startedAt: null }), 0)).toEqual({ kind: 'starting', text: 'Calling…' });
    expect(callRowState(call({ phase: 'ended', endedAt: 0 }), 0)).toEqual({ kind: 'ended', text: 'Ended' });
  });
});

// No cap on calls (Dec 24 2026): one live, any number paused. The rail stays compact with many.
describe('railCallRows: many calls', () => {
  const ten = () => {
    const out: Record<string, ReturnType<typeof call>> = {};
    for (let i = 0; i < 7; i += 1) out[`p${i}`] = call({ key: `p${i}`, paused: true, pausedAt: i });
    out.w1 = call({ key: 'w1', paused: true, waiting: 'input' });
    out.live = call({ key: 'live' });
    out.w2 = call({ key: 'w2', paused: true, waiting: 'approval' });
    return out;
  };

  it('folds the plain paused calls into one "+N paused" once the frame would list more than a few rows', () => {
    expect(RAIL_CALLS_MAX_ROWS).toBe(4);
    const { rows, folded } = railCallRows(ten(), 0, false);
    expect(rows.map((c) => c.key)).toEqual(['live', 'w1', 'w2']);
    expect(folded).toBe(7);
  });

  it('opened, lists them all: the live call, then the waiting ones, then the paused', () => {
    const { rows, folded } = railCallRows(ten(), 0, true);
    expect(rows.map((c) => c.key).slice(0, 3)).toEqual(['live', 'w1', 'w2']);
    expect(rows).toHaveLength(10);
    expect(folded).toBe(0);
  });

  it('a few calls never fold', () => {
    const few = { a: call({ key: 'a', paused: true }), b: call({ key: 'b' }), c: call({ key: 'c', paused: true }) };
    const { rows, folded } = railCallRows(few, 0, false);
    expect(rows.map((c) => c.key)).toEqual(['b', 'a', 'c']);
    expect(folded).toBe(0);
  });

  it('the 📞N badge: up to 9, then 9+', () => {
    expect(callCountBadge(0)).toBe('');
    expect(callCountBadge(9)).toBe('9');
    expect(callCountBadge(10)).toBe('9+');
  });
});

describe('railCalls and the heading', () => {
  it('lists open calls oldest first, and an ended one only for a few seconds', () => {
    const calls = { a: call({ key: 'a' }), b: call({ key: 'b', phase: 'ended', endedAt: 1_000 }), c: call({ key: 'c', phase: 'failed', endedAt: 0, panelClosed: true }) };
    expect(railCalls(calls, 1_000 + ENDED_ROW_MS - 1).map((c) => c.key)).toEqual(['a', 'b']);
    expect(railCalls(calls, 1_000 + ENDED_ROW_MS).map((c) => c.key)).toEqual(['a']);
  });

  it('amber when a call or a pinned session waits; calls tone otherwise; none with no call', () => {
    const pinnedWaiting = { status: 'approval', pinned: true } as never;
    expect(headingTone([], [])).toBe('none');
    expect(headingTone([call()], [])).toBe('calls');
    expect(headingTone([call({ waiting: 'input' })], [])).toBe('waiting');
    expect(headingTone([], [pinnedWaiting])).toBe('waiting');
    expect(sessionWaits({ status: 'idle', pendingRequest: { kind: 'question' } } as never)).toBe(true);
    expect(sessionWaits({ status: 'working' } as never)).toBe(false);
  });
});
