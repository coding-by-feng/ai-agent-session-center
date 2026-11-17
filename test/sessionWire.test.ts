/**
 * Session updates as changes (Nov 2026).
 *
 * Every hook used to send the whole session again: prompt history, tool log, responses. Measured on a
 * 2 GB box, one prompt with 60 tool calls put 1.5 MB on a remote device's socket, nearly all of it text
 * the device already had. A device that says it understands patches now gets only what changed since
 * the last thing sent, numbered so that a missed one is noticed and healed with a full copy.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createSessionWire, type SessionWire } from '../server/sessionWire.js';
import { applySessionPatch, type SessionPatch } from '../src/lib/sessionPatch.js';

type Dict = Record<string, unknown>;
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function session(over: Dict = {}): Dict {
  return {
    sessionId: 's1', status: 'working', title: 'Fix login', lastActivityAt: 1000, toolUsage: { Bash: 1 },
    // A real session is mostly text the device already holds; this stands in for it.
    promptHistory: [{ text: `first prompt ${'lorem ipsum '.repeat(60)}`, timestamp: 1 }],
    toolLog: [{ tool: 'Bash', input: 'ls', timestamp: 2 }],
    remoteVisible: true,
    ...over,
  };
}

/** A device that understands patches: holds each session at the rev it last received. */
function device() {
  const held = new Map<string, { rev: number; session: Dict }>();
  return {
    held,
    take(raw: string): 'applied' | 'resync' {
      const msg = JSON.parse(raw) as Dict;
      if (msg.type === 'session_update') {
        const s = msg.session as Dict;
        held.set(s.sessionId as string, { rev: msg.rev as number, session: s });
        return 'applied';
      }
      const patch = msg as unknown as SessionPatch;
      const mine = held.get(patch.sessionId);
      if (!mine || mine.rev !== patch.base) return 'resync';
      held.set(patch.sessionId, { rev: patch.rev, session: applySessionPatch(mine.session, patch) });
      return 'applied';
    },
  };
}

let wire: SessionWire;
beforeEach(() => { wire = createSessionWire(); });

describe('encoding a session update', () => {
  it('sends a session whole the first time, numbered', () => {
    const out = wire.encode({ type: 'session_update', session: session() });
    expect(out.patch).toBeNull();
    const full = JSON.parse(out.full) as Dict;
    expect(full.type).toBe('session_update');
    expect(full.session).toEqual(plain(session()));
    expect(full.rev).toBe(1);
  });

  it('then sends only what changed, and the device ends with exactly the server\'s session', () => {
    const d = device();
    d.take(wire.encode({ type: 'session_update', session: session() }).full);
    const next = session({
      status: 'waiting', lastActivityAt: 2000,
      toolLog: [{ tool: 'Bash', input: 'ls', timestamp: 2 }, { tool: 'Edit', input: 'a.ts', timestamp: 3 }],
    });
    const out = wire.encode({ type: 'session_update', session: next });
    expect(out.patch).not.toBeNull();
    const patch = JSON.parse(out.patch!) as SessionPatch;
    expect(patch).toMatchObject({ type: 'session_patch', sessionId: 's1', base: 1, rev: 2 });
    expect(patch.set).toEqual({ status: 'waiting', lastActivityAt: 2000 });
    expect(patch.splice).toEqual({ toolLog: { drop: 0, keep: 1, push: [{ tool: 'Edit', input: 'a.ts', timestamp: 3 }] } });
    expect(out.patch!.length).toBeLessThan(out.full.length / 2);
    expect(d.take(out.patch!)).toBe('applied');
    expect(d.held.get('s1')!.session).toEqual(plain(next));
    // The whole copy still carries the same number, for a device that takes no patches.
    expect((JSON.parse(out.full) as Dict).rev).toBe(2);
  });

  it('describes a list that lost its oldest entries and gained new ones without resending it', () => {
    const d = device();
    const log = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({ tool: 'Bash', input: `cmd ${from + i}`, timestamp: from + i }));
    d.take(wire.encode({ type: 'session_update', session: session({ toolLog: log(0, 200) }) }).full);
    const next = session({ toolLog: log(3, 203) }); // capped at 200: three fell off, three were added
    const out = wire.encode({ type: 'session_update', session: next });
    const patch = JSON.parse(out.patch!) as SessionPatch;
    expect(patch.splice!.toolLog).toMatchObject({ drop: 3, keep: 197 });
    expect(patch.splice!.toolLog.push).toHaveLength(3);
    d.take(out.patch!);
    expect(d.held.get('s1')!.session).toEqual(plain(next));
  });

  it('describes a changed last entry (a tool call that got its result) as one replaced entry', () => {
    const d = device();
    const call = (tool: string, extra: Dict = {}) => ({ tool, input: `${tool} ${'argument '.repeat(12)}`, ...extra });
    d.take(wire.encode({ type: 'session_update', session: session({ toolLog: [call('A'), call('B'), call('C')] }) }).full);
    const next = session({ toolLog: [call('A'), call('B'), call('C', { detail: 'done' })] });
    const out = wire.encode({ type: 'session_update', session: next });
    expect((JSON.parse(out.patch!) as SessionPatch).splice!.toolLog).toEqual({ drop: 0, keep: 2, push: [call('C', { detail: 'done' })] });
    d.take(out.patch!);
    expect(d.held.get('s1')!.session).toEqual(plain(next));
  });

  it('removes a field that went away, and carries the team along', () => {
    const d = device();
    d.take(wire.encode({ type: 'session_update', session: session({ pendingRequest: { id: 'x' } }) }).full);
    const next = session();
    const out = wire.encode({ type: 'session_update', session: next, team: { id: 't1' } });
    const patch = JSON.parse(out.patch!) as SessionPatch & { team?: unknown };
    expect(patch.del).toEqual(['pendingRequest']);
    expect(patch.team).toEqual({ id: 't1' });
    d.take(out.patch!);
    expect(d.held.get('s1')!.session).toEqual(plain(next));
  });

  it('sends nothing but the number when nothing changed', () => {
    wire.encode({ type: 'session_update', session: session() });
    const out = wire.encode({ type: 'session_update', session: session() });
    expect(JSON.parse(out.patch!)).toEqual({ type: 'session_patch', sessionId: 's1', base: 1, rev: 2 });
  });

  it.each([
    ['a card moving to a new id', { replacesId: 'term-1' }],
    ['a session becoming shared', { remoteVisible: false }],
  ])('sends %s whole: a device may not hold the session yet', (_what, before) => {
    wire.encode({ type: 'session_update', session: session(before.remoteVisible === false ? { remoteVisible: false } : {}) });
    const out = wire.encode({ type: 'session_update', session: session(before.replacesId ? { replacesId: 'term-1' } : { remoteVisible: true }) });
    expect(out.patch).toBeNull();
  });

  it('falls back to the whole session when the change is most of it', () => {
    wire.encode({ type: 'session_update', session: session() });
    const out = wire.encode({ type: 'session_update', session: session({ title: 'x'.repeat(5000) }) });
    expect(out.patch).toBeNull();
  });

  it('resends a short list whole when describing the change would be longer', () => {
    wire.encode({ type: 'session_update', session: session({ tags: ['a'] }) });
    const out = wire.encode({ type: 'session_update', session: session({ tags: ['a', 'b'] }) });
    const patch = JSON.parse(out.patch!) as SessionPatch;
    expect(patch.set).toEqual({ tags: ['a', 'b'] });
    expect(patch.splice).toBeUndefined();
  });

  it('a device that missed one update notices, asks, and is whole again after the resync copy', () => {
    const d = device();
    d.take(wire.encode({ type: 'session_update', session: session() }).full);
    wire.encode({ type: 'session_update', session: session({ status: 'waiting' }) }); // never delivered
    const out = wire.encode({ type: 'session_update', session: session({ status: 'idle' }) });
    expect(d.take(out.patch!)).toBe('resync');
    d.take(wire.current('s1')!);
    expect(d.held.get('s1')).toEqual({ rev: 3, session: plain(session({ status: 'idle' })) });
    // And the next change applies again.
    const after = wire.encode({ type: 'session_update', session: session({ status: 'working' }) });
    expect(d.take(after.patch!)).toBe('applied');
  });

  it('a snapshot states each session as it is now, and later changes build on that', () => {
    const d = device();
    wire.encode({ type: 'session_update', session: session() });
    // The store moved on without a broadcast (a silent decay); a device connects and gets a snapshot.
    const now = session({ status: 'idle' });
    const revs = wire.refresh([now]);
    expect(revs).toEqual({ s1: 2 });
    d.held.set('s1', { rev: revs.s1, session: plain(now) });
    const out = wire.encode({ type: 'session_update', session: session({ status: 'prompting' }) });
    expect(d.take(out.patch!)).toBe('applied');
    expect(d.held.get('s1')!.session.status).toBe('prompting');
    // Unchanged since the last send: the number stays.
    expect(wire.refresh([session({ status: 'prompting' })])).toEqual({ s1: 3 });
  });

  // Review findings (Nov 2026).
  it('forgets the id a card moved away from: nothing else ever removes it', () => {
    wire.encode({ type: 'session_update', session: session({ sessionId: 'term-1' }) });
    wire.encode({ type: 'session_update', session: session({ sessionId: 's1', replacesId: 'term-1' }) });
    expect(wire.current('term-1')).toBeNull();
    expect(wire.current('s1')).not.toBeNull();
  });

  it('never repeats the one-time move in a whole copy sent on request, and removes it from a device that got it', () => {
    const d = device();
    d.take(wire.encode({ type: 'session_update', session: session({ replacesId: 'term-1' }) }).full);
    expect((d.held.get('s1')!.session).replacesId).toBe('term-1');
    // A resync before the next update: the page acted on the move once already.
    expect((JSON.parse(wire.current('s1')!) as { session: Dict }).session.replacesId).toBeUndefined();
    const out = wire.encode({ type: 'session_update', session: session({ status: 'idle' }) });
    expect((JSON.parse(out.patch!) as SessionPatch).del).toEqual(['replacesId']);
    d.take(out.patch!);
    expect(d.held.get('s1')!.session.replacesId).toBeUndefined();
  });

  it('forgets a removed session', () => {
    wire.encode({ type: 'session_update', session: session() });
    wire.forget('s1');
    expect(wire.current('s1')).toBeNull();
    expect(wire.encode({ type: 'session_update', session: session() }).patch).toBeNull();
  });

  it('holds across a long random run: every device state equals the server\'s session', () => {
    let seed = 42;
    const rand = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
    const d = device();
    let s = session({ events: [], responseLog: [] });
    d.take(wire.encode({ type: 'session_update', session: s }).full);
    for (let step = 0; step < 400; step += 1) {
      const next: Dict = { ...s };
      const pick = rand(9);
      if (pick === 0) next.status = ['idle', 'working', 'waiting', 'approval'][rand(4)];
      if (pick === 1) next.lastActivityAt = step * 10;
      if (pick === 2) next.toolLog = [...(s.toolLog as unknown[]), { tool: 'T', n: step }].slice(-20);
      if (pick === 3) next.events = [...(s.events as unknown[]), { e: step }].slice(-5);
      if (pick === 4) { const log = [...(s.toolLog as Dict[])]; if (log.length) log[log.length - 1] = { ...log[log.length - 1], detail: `d${step}` }; next.toolLog = log; }
      if (pick === 5) next.pendingRequest = rand(2) ? { id: step } : undefined;
      if (pick === 6) next.toolUsage = { ...(s.toolUsage as Dict), [`t${rand(4)}`]: step };
      if (pick === 7) next.responseLog = rand(3) ? [...(s.responseLog as unknown[]), `answer ${step}`].slice(-4) : [];
      if (pick === 8) next.currentPrompt = rand(2) ? `prompt ${step} "quoted" ☃ \n line` : null;
      s = next;
      const out = wire.encode({ type: 'session_update', session: s });
      expect(d.take(out.patch ?? out.full)).toBe('applied');
      expect(d.held.get('s1')!.session).toEqual(plain(s));
    }
  });
});
