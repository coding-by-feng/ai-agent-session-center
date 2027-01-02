// test/mcp/selfSeat.test.ts — a `self` seat (Dec 10 2026): every plain agent session AASC launches gets the `aasc`
// tools, scoped to itself. One seat per terminal, never listed with the centrals, never kept in the book; its scope is
// the card on its own terminal; it gets a short allow-list of tools; and the steering rails let it act on itself (the
// person who just asked it is not "a person driving it a moment ago").
import { describe, expect, it, vi } from 'vitest';
import type { Session } from '../../src/types/session.js';
import { createCentralRegistry, defaultToolsets } from '../../server/mcp/centrals.js';
import { scopePredicate } from '../../server/mcp/scope.js';
import { SELF_TOOLS, toolsFor } from '../../server/mcp/registry.js';
import { assertMayEditCard, assertMaySteer, SteerRefusal, type SteerContext } from '../../server/mcp/policy.js';
import { MCP_MAX_PHASE } from '../../server/mcp/types.js';
import { dataOf, makeCentral, makeCtx, makeSession, NOW, run, runRefused } from './toolHarness.js';
import { queueWorld, worker } from './queueToolFixtures.js';

vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));
const book = vi.hoisted(() => ({ keep: vi.fn() }));
vi.mock('../../server/centralBook.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../server/centralBook.js')>()),
  keepCentral: book.keep,
}));

const selfInput = (terminalId: string) => ({ kind: 'self' as const, scopeRef: terminalId, cli: 'claude' as const, permissionMode: null });

describe('the registry', () => {
  it('mints one seat per terminal, never lists it with the centrals and never keeps it in the book', () => {
    const reg = createCentralRegistry();
    const a = reg.mint(selfInput('term-a'));
    reg.mint(selfInput('term-b'));
    reg.mint({ kind: 'global', scopeRef: null, cli: 'claude', permissionMode: null });
    expect(a.kind).toBe('self');
    expect(a.scopeRef).toBe('term-a');
    expect(a.name).toBeNull();
    expect(reg.list().map((r) => r.kind)).toEqual(['global']);
    expect(book.keep.mock.calls.map(([, kept]) => kept.kind)).toEqual(['global']);
    expect(reg.byToken(a.token)?.centralId).toBe(a.centralId);
    reg.attachTerminal(a.centralId, 'term-a');
    expect(reg.byTerminal('term-a')?.kind).toBe('self');
  });

  it('refuses a second seat for the same terminal, and a seat with no terminal', () => {
    const reg = createCentralRegistry();
    reg.mint(selfInput('term-a'));
    expect(() => reg.mint(selfInput('term-a'))).toThrow();
    expect(() => reg.mint({ ...selfInput(''), scopeRef: null })).toThrow(/terminal/);
  });

  it('gets every toolset: the allow-list in toolsFor is what limits it', () => {
    expect(defaultToolsets('self', 'codex')).toEqual(defaultToolsets('global', 'claude'));
  });
});

describe('the scope', () => {
  it('is the card on its own terminal, whatever its id became', () => {
    const inScope = scopePredicate({ kind: 'self', scopeRef: 'term-a' }, []);
    expect(inScope(makeSession('claude-uuid', { terminalId: 'term-a' }))).toBe(true);
    expect(inScope(makeSession('other', { terminalId: 'term-b' }))).toBe(false);
    expect(inScope(makeSession('none', { terminalId: undefined }))).toBe(false);
  });
});

describe('the tools', () => {
  const self = makeCentral('self', 'term-a', { terminalId: 'term-a' });
  const names = toolsFor(self, MCP_MAX_PHASE).map((t) => t.name);

  it('are exactly the allow-list, every name a real tool', () => {
    expect(new Set(names)).toEqual(SELF_TOOLS);
  });

  // Dec 15 2026: prompt_send, task_delegate and session_create are in, each behind an Allow card (selfReach.test.ts).
  it('hold nothing that runs a command, presses a key, ends a session or starts unattended sends', () => {
    for (const banned of ['command_run', 'key_send', 'request_answer', 'session_kill', 'session_restart', 'session_interrupt',
      'session_close', 'queue_clear', 'queue_fire_now', 'queue_set_auto_send', 'snippet_delete', 'note_delete',
      'agenda_delete', 'central_list', 'central_set_runtime', 'chat_transcript']) {
      expect(names).not.toContain(banned);
    }
  });

  // Dec 23 2026: the /aasc-sync skill. The cloud reaches it only as the sync list, Sync now and a job's progress;
  // Sync now is outward, so the person allows each one on its card (no Always allow).
  it('reach the cloud only to read the sync list, follow a job and Sync now, which waits for the person each time', async () => {
    const { allTools } = await import('../../server/mcp/registry.js');
    const { grantableRisk } = await import('../../server/mcp/grants.js');
    const cloud = names.filter((n) => n.startsWith('cloud_') || n.startsWith('remote_')).sort();
    expect(cloud).toEqual(['cloud_job_get', 'cloud_sync_now', 'cloud_sync_status']);
    const now = allTools().find((t) => t.name === 'cloud_sync_now');
    expect(now?.risk).toBe('outward');
    expect(grantableRisk('outward')).toBe(false);
  });

  it('let it queue for itself, read its card and status, and use the person’s library', () => {
    for (const wanted of ['session_list', 'session_get', 'queue_get', 'queue_add_item', 'queue_edit_item', 'prompt_status',
      'snippet_list', 'snippet_use', 'note_add', 'agenda_add', 'scope_get', 'confirm_wait']) {
      expect(names).toContain(wanted);
    }
  });
});

describe('the rails', () => {
  const self = makeCentral('self', 'term-a', { terminalId: 'term-a' });
  const own = makeSession('s-own', { terminalId: 'term-a', status: 'working', handsOff: true });
  const ctx = (over: Partial<SteerContext> = {}): SteerContext => ({
    inScope: (s) => s.terminalId === 'term-a',
    // The person typed to it a second ago: that is who asked it to queue.
    controller: () => ({ clientId: 'desktop-1', lastActivityAt: NOW - 1_000, lastInputAt: NOW - 1_000 }),
    isLocked: () => false,
    isOpsTerminal: () => false,
    now: () => NOW,
    ...over,
  });

  it('let a seat steer and edit its own session, even right after the person typed and under hands-off', () => {
    expect(() => assertMaySteer(self, own, ctx())).not.toThrow();
    expect(() => assertMayEditCard(self, own, ctx())).not.toThrow();
  });

  it('keep it off every other session', () => {
    const other = makeSession('s-other', { terminalId: 'term-b', status: 'waiting' });
    try {
      assertMaySteer(self, other, ctx());
      throw new Error('let through');
    } catch (err) {
      expect(err).toBeInstanceOf(SteerRefusal);
      expect((err as SteerRefusal).code).toBe('NOT_IN_SCOPE');
    }
  });

  it('still refuse an ended session and keep the person’s Esc hold', () => {
    expect(() => assertMaySteer(self, { ...own, status: 'ended' } as Session, ctx())).toThrow(SteerRefusal);
    expect(() => assertMaySteer(self, { ...own, userCancelledAt: NOW - 500 } as Session, ctx())).toThrow(SteerRefusal);
  });
});

describe('the tools at work', () => {
  const self = makeCentral('self', 'term-s1', { terminalId: 'term-s1' });
  // s1 is the seat's own session (the person typed to it a second ago); s2 is someone else's.
  const sessions = () => [worker('s1', { status: 'working' }), worker('s2')];
  const typedJustNow = () => ({ clientId: 'desktop-1', lastActivityAt: NOW - 1_000, lastInputAt: NOW - 1_000 });

  it('queues a prompt for itself, stored paused for the person to review, right after the person asked', async () => {
    const w = queueWorld({ central: self, sessions: sessions(), controller: typedJustNow });
    await w.call('queue_add_item', { id: 's1', text: 'explain the call cost' });
    expect(w.store.rows.get('s1')?.items).toEqual([expect.objectContaining({ text: 'explain the call cost', disabled: true })]);
  });

  it('cannot queue for another session', async () => {
    const w = queueWorld({ central: self, sessions: sessions() });
    expect((await w.refused('queue_add_item', { id: 's2', text: 'x' })).code).toBe('NOT_IN_SCOPE');
    expect(w.store.writes).toHaveLength(0);
  });

  it('lists every card read-only, but reads only its own in detail', async () => {
    const { ctx } = makeCtx({ central: self, sessions: sessions() });
    const listed = await dataOf<{ sessions: { id: string }[] }>('session_list', {}, ctx);
    expect(listed.sessions.map((s) => s.id).sort()).toEqual(['s1', 's2']);
    // Jan 2 2027: it said "2 sessions in your scope", and every call on the second one was refused as outside it.
    const { summary } = await run('session_list', {}, ctx);
    expect(summary).toMatch(/^2 sessions in this AASC: /);
    expect(summary).not.toContain('in your scope');
    expect(summary).toContain('scope_get');
    expect((await runRefused('session_get', { id: 's2' }, ctx)).code).toBe('NOT_IN_SCOPE');
    expect((await run('session_get', { id: 's1' }, ctx)).summary).toBeTruthy();
  });
});
