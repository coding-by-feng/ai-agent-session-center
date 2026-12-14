// remoteRelayRules.test.ts — what may cross the in-window relay to a paired computer (Dec 3 2026). Pure rules.
import { describe, it, expect } from 'vitest';
import { readCommandCatalog, readInbound, relayBackoff, relayOutbound, relaySocketUrl, sessionProjectPath, slimSession, RELAY_MAX_COMMANDS, RELAY_MAX_INPUT } from '../electron/remote/relayRules.js';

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
    expect(snap).toEqual({
      kind: 'snapshot',
      sessions: [{ sessionId: 's1', title: 'Exmouth', projectName: 'exmouth', status: 'idle', terminalId: 'term-9', cliSource: 'claude', lastActivityAt: 5 }],
      // Dec 14 2026: the folder stays beside the sessions for the hub's `/` list lookup; the page gets `sessions` only.
      paths: [['s1', '/Users/x/secret']],
    });
    expect(JSON.stringify(snap && 'sessions' in snap ? snap.sessions : null)).not.toMatch(/secret|a prompt|--x/);
    const update = readInbound(JSON.stringify({ type: 'session_update', session }));
    expect(update?.kind).toBe('session');
    expect(update && 'path' in update ? update.path : undefined).toBe('/Users/x/secret');
    expect(JSON.stringify(update && 'session' in update ? update.session : null)).not.toMatch(/secret/);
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

describe('the `/` list catalog (Dec 14 2026)', () => {
  it('reads only an absolute, printable project folder', () => {
    expect(sessionProjectPath({ projectPath: '/Users/kts/app' })).toBe('/Users/kts/app');
    expect(sessionProjectPath({ projectPath: 'C:\\work\\app' })).toBe('C:\\work\\app');
    for (const bad of ['relative/path', '', '/a\u0000b', 42, undefined]) expect(sessionProjectPath({ projectPath: bad })).toBeNull();
    expect(sessionProjectPath(null)).toBeNull();
  });

  it('keeps the fields the list draws, for the asked CLI only, and never a sourcePath', () => {
    const catalog = readCommandCatalog({
      entries: [
        { name: 'punctuation', description: 'Fix\u0007 marks', cli: 'claude', kind: 'skill', source: 'project', sourcePath: '/Users/kts/.claude/skills/punctuation/SKILL.md' },
        { name: 'review', description: '', cli: 'claude', kind: 'command', source: 'plugin', pluginName: 'code-review' },
        { name: 'codex-only', description: '', cli: 'codex', kind: 'skill', source: 'global' },
        { name: '../escape', description: '', cli: 'claude', kind: 'skill', source: 'global' },
        { name: 'odd', description: '', cli: 'claude', kind: 'agent', source: 'global' },
      ],
      usage: { '/punctuation': 3, '/review': -1, 'nope': 4, '$x': Infinity },
    }, 'claude');
    expect(catalog.entries).toEqual([
      { name: 'punctuation', description: 'Fix  marks', cli: 'claude', kind: 'skill', source: 'project' },
      { name: 'review', description: '', cli: 'claude', kind: 'command', source: 'plugin', pluginName: 'code-review' },
    ]);
    expect(catalog.usage).toEqual({ '/punctuation': 3 });
    expect(JSON.stringify(catalog)).not.toMatch(/SKILL\.md|\/Users/);
  });

  it('caps the entries and survives garbage', () => {
    const many = Array.from({ length: RELAY_MAX_COMMANDS + 50 }, (_, i) => ({ name: `c${i}`, description: '', cli: 'codex', kind: 'skill', source: 'global' }));
    expect(readCommandCatalog({ entries: many }, 'codex').entries).toHaveLength(RELAY_MAX_COMMANDS);
    expect(readCommandCatalog('x', 'claude')).toEqual({ entries: [], usage: {} });
    expect(readCommandCatalog({ entries: 'no', usage: [] }, 'claude')).toEqual({ entries: [], usage: {} });
  });
});
