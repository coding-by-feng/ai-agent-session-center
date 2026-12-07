// remoteRelayRules.test.ts — what may cross the in-window relay to a paired computer (Dec 3 2026). Pure rules.
import { describe, it, expect } from 'vitest';
import { readInbound, relayBackoff, relayOutbound, relaySocketUrl, slimSession, RELAY_MAX_INPUT } from '../electron/remote/relayRules.js';

const out = (msg: unknown) => relayOutbound(JSON.stringify(msg));

describe('relayOutbound (page → computer)', () => {
  it('passes the four terminal messages, re-written with only their own fields', () => {
    expect(out({ type: 'terminal_subscribe', terminalId: 'term-1', extra: 'x' })?.json).toBe('{"type":"terminal_subscribe","terminalId":"term-1"}');
    expect(out({ type: 'terminal_disconnect', terminalId: 'term-1' })?.type).toBe('terminal_disconnect');
    expect(out({ type: 'terminal_input', terminalId: 'term-1', data: 'ls\r', probe: 3 })?.json).toBe('{"type":"terminal_input","terminalId":"term-1","data":"ls\\r"}');
    expect(out({ type: 'terminal_resize', terminalId: 'term-1', cols: 120, rows: 40 })?.json).toBe('{"type":"terminal_resize","terminalId":"term-1","cols":120,"rows":40}');
  });

  it('drops everything else the computer\'s socket would take, and malformed or oversized ones', () => {
    for (const type of ['terminal_clear', 'kill_session', 'queue_update', 'set_share', 'presence_claim']) {
      expect(out({ type, terminalId: 'term-1' })).toBeNull();
    }
    expect(out({ type: 'terminal_input', terminalId: '../x', data: 'a' })).toBeNull();
    expect(out({ type: 'terminal_input', terminalId: 'term-1', data: '' })).toBeNull();
    expect(out({ type: 'terminal_input', terminalId: 'term-1', data: 'a'.repeat(RELAY_MAX_INPUT + 1) })).toBeNull();
    expect(out({ type: 'terminal_resize', terminalId: 'term-1', cols: 0, rows: 40 })).toBeNull();
    expect(out({ type: 'terminal_resize', terminalId: 'term-1', cols: 80.5, rows: 40 })).toBeNull();
    expect(relayOutbound('not json')).toBeNull();
    expect(relayOutbound({ type: 'terminal_subscribe', terminalId: 'term-1' })).toBeNull();
    expect(relayOutbound('[1]')).toBeNull();
  });
});

describe('readInbound (computer → page)', () => {
  const session = {
    sessionId: 's1', title: 'Exmouth', projectName: 'exmouth', status: 'idle', terminalId: 'term-9', cliSource: 'claude',
    lastActivityAt: 5, projectPath: '/Users/x/secret', promptHistory: [{ text: 'a prompt' }], startupCommand: 'claude --x',
  };

  it('slims sessions to what the panel shows: never a path, prompt or command', () => {
    const snap = readInbound(JSON.stringify({ type: 'snapshot', sessions: { s1: session }, teams: {}, seq: 1 }));
    expect(snap).toEqual({ kind: 'snapshot', sessions: [{ sessionId: 's1', title: 'Exmouth', projectName: 'exmouth', status: 'idle', terminalId: 'term-9', cliSource: 'claude', lastActivityAt: 5 }] });
    expect(JSON.stringify(snap)).not.toMatch(/secret|a prompt|--x/);
    expect(readInbound(JSON.stringify({ type: 'session_update', session }))?.kind).toBe('session');
    expect(readInbound(JSON.stringify({ type: 'session_removed', sessionId: 's1' }))).toEqual({ kind: 'removed', sessionId: 's1' });
  });

  it('passes terminal frames as sent, a control_denied re-written, and drops the rest', () => {
    const raw = JSON.stringify({ type: 'terminal_output', terminalId: 'term-9', data: 'aGk=' });
    expect(readInbound(raw)).toEqual({ kind: 'terminal', terminalId: 'term-9', raw });
    const denied = readInbound(JSON.stringify({ type: 'control_denied', sessionId: 's1', terminalId: 'term-9', by: 'iPhone', byClientId: 'secret-id' }));
    expect(denied?.kind).toBe('denied');
    expect(denied && 'json' in denied ? JSON.parse(denied.json) : null).toEqual({ type: 'control_denied', sessionId: 's1', terminalId: 'term-9', by: 'iPhone' });
    for (const type of ['queue_update', 'hook_stats', 'presence', 'agenda_update', 'team_update']) {
      expect(readInbound(JSON.stringify({ type, sessionId: 's1' }))).toBeNull();
    }
    expect(readInbound('garbage')).toBeNull();
  });

  it('refuses a session id or terminal id outside the rule, and cleans control characters out of titles', () => {
    expect(slimSession({ ...session, sessionId: 'a/b' })).toBeNull();
    expect(slimSession({ ...session, terminalId: 'x y' })?.terminalId).toBeNull();
    expect(slimSession({ ...session, title: 'a\u001b[31mb' })?.title).toBe('a [31mb');
  });
});

describe('relaySocketUrl and relayBackoff', () => {
  it('uses ws:// for http and wss:// for https, at /ws with this computer\'s id and name', () => {
    expect(relaySocketUrl('http://192.168.1.20:3333', 'cid', 'Kason’s Mac')).toBe('ws://192.168.1.20:3333/ws?clientId=cid&label=Kason%E2%80%99s+Mac');
    expect(relaySocketUrl('https://order-x.aasc.work', 'cid', 'm')).toBe('wss://order-x.aasc.work/ws?clientId=cid&label=m');
  });

  it('backs off and stays at its longest gap', () => {
    expect([0, 1, 2, 3, 4, 9].map(relayBackoff)).toEqual([1000, 2000, 5000, 10000, 30000, 30000]);
  });
});
