// test/mcp/globalsBetween.test.ts — two global centrals on one Mac (Dec 2026): they never work on one session at once,
// never act on each other's card or workers, and each task says which one sent it. Built on the real registry, context,
// ledger and rails; nothing is typed anywhere.
import { describe, expect, it, vi } from 'vitest';
import type { Session } from '../../src/types/session.js';
import { contextFor, neverAborted } from '../../server/mcp/callContext.js';
import { installCentralBook } from '../../server/centralBook.js';
import { createCentralRegistry } from '../../server/mcp/centrals.js';
import { createEventHub } from '../../server/mcp/events.js';
import { createGlobalHolds, HOLD_MS } from '../../server/mcp/globalHold.js';
import { LIVE_WORKERS_TOTAL_DEFAULT, totalWorkerCap } from '../../server/mcp/routerConfig.js';
import type { McpDeps } from '../../server/mcp/server.js';
import { ToolError } from '../../server/mcp/types.js';
import { createWorkerRegistry } from '../../server/mcp/workers.js';
import { testDeliver } from './deliverFixtures.js';
import { fakeBus, globalInput, roomInput } from './centralFixtures.js';
import { fakeClient, ok, makeRoom, makeSession, NOW } from './toolHarness.js';
import type { ToolContext, ToolDef } from '../../server/mcp/registry.js';
import { alertTools } from '../../server/mcp/tools/alerts.js';
import { centralTools } from '../../server/mcp/tools/central.js';
import { noteDeleteTool } from '../../server/mcp/tools/deletes.js';
import { noteWriteTools as noteTools } from '../../server/mcp/tools/noteWrite.js';
import { roomWriteTools } from '../../server/mcp/tools/roomWrite.js';

function world() {
  let now = NOW;
  const registry = createCentralRegistry();
  const a = registry.mint(globalInput({ name: 'Content' }));
  const b = registry.mint(globalInput({ name: 'Research' }));
  const r = registry.mint(roomInput('r1'));
  const central = (c: typeof a, id: string): Session =>
    makeSession(id, { terminalId: `t-${id}`, central: { centralId: c.centralId, kind: c.kind, scopeRef: c.scopeRef } });
  const sessions: Session[] = [
    central(a, 'card-a'), central(b, 'card-b'), central(r, 'card-r'),
    makeSession('free', { terminalId: 't-free', status: 'waiting' }),
    makeSession('as', { terminalId: 't-as', status: 'waiting' }),
  ];
  for (const [c, t] of [[a, 't-card-a'], [b, 't-card-b'], [r, 't-card-r']] as const) registry.attachTerminal(c.centralId, t);
  const t = testDeliver({ sessions: () => sessions });
  for (const s of sessions) t.ledgerDeps.setSession(s);
  const workers = createWorkerRegistry({ controller: () => null });
  workers.add({ centralId: a.centralId, terminalId: 't-as', openedAt: NOW - 1, folder: '/a', cli: 'claude' });
  const deps: McpDeps = {
    registry, workers,
    client: () => fakeClient(),
    sessions: () => sessions,
    rooms: () => [makeRoom('r1', ['free', 'as'])],
    events: createEventHub(fakeBus().subscribe),
    now: () => now,
    deliver: t.deliver,
  };
  const ctx = (c: typeof a) => contextFor(c.centralId, deps, neverAborted);
  const set = (id: string, over: Partial<Session>): void => {
    const i = sessions.findIndex((s) => s.sessionId === id);
    sessions[i] = { ...sessions[i], ...over };
  };
  return { registry, a, b, r, ctx, t, workers, set, deps, byId: (id: string) => sessions.find((s) => s.sessionId === id)!, pass: (ms: number) => { now += ms; } };
}

const codeOf = (f: () => unknown): string | null => {
  try {
    f();
    return null;
  } catch (err) {
    if (err instanceof ToolError) return err.code;
    throw err;
  }
};

describe('one session, two global centrals', () => {
  it('both delegate at the same moment: one task, the other BUSY', () => {
    const w = world();
    const delegate = (c: typeof w.a) => {
      const ctx = w.ctx(c);
      ctx.mayDrive(w.byId('free'));
      return ctx.ledger.create({ central: ctx.central, session: w.byId('free'), task: 'go' });
    };
    expect(codeOf(() => delegate(w.a))).toBeNull();
    expect(codeOf(() => delegate(w.b))).toBe('BUSY');
    expect(w.ctx(w.b).ledger.list()).toEqual([]);
  });

  it('a raw prompt from one holds it: BUSY for the other at once, not for itself', () => {
    const w = world();
    w.ctx(w.a).mayDrive(w.byId('free'));
    expect(codeOf(() => w.ctx(w.b).mayDrive(w.byId('free')))).toBe('BUSY');
    expect(codeOf(() => w.ctx(w.b).mayEnd(w.byId('free')))).toBe('BUSY');
    expect(codeOf(() => w.ctx(w.a).mayDrive(w.byId('free')))).toBeNull();
    expect(() => w.ctx(w.b).mayDrive(w.byId('free'))).toThrow(/\(Content\)/);
  });

  it('…for as long as its turn runs, and no longer', () => {
    const w = world();
    w.ctx(w.a).mayDrive(w.byId('free'));
    w.set('free', { status: 'working' });
    w.pass(HOLD_MS * 100);
    expect(codeOf(() => w.ctx(w.b).mayDrive(w.byId('free')))).toBe('BUSY');
    w.set('free', { status: 'waiting' });
    expect(codeOf(() => w.ctx(w.b).mayDrive(w.byId('free')))).toBeNull();
  });

  it('a probe (a dry run) and a refused steer hold nothing', () => {
    const w = world();
    w.ctx(w.a).mayDrive(w.byId('free'), { probe: true });
    expect(codeOf(() => w.ctx(w.b).mayDrive(w.byId('free'), { probe: true }))).toBeNull();
    w.set('free', { handsOff: true });
    expect(codeOf(() => w.ctx(w.a).mayDrive(w.byId('free')))).toBe('HANDS_OFF');
    w.set('free', { handsOff: false });
    expect(codeOf(() => w.ctx(w.b).mayDrive(w.byId('free')))).toBeNull();
  });

  it('a revoked central holds nothing, and a room central is asked what it always was', () => {
    const w = world();
    w.ctx(w.a).mayDrive(w.byId('free'));
    expect(codeOf(() => w.ctx(w.r).mayDrive(w.byId('free')))).toBeNull();
    w.registry.revoke(w.a.centralId);
    expect(codeOf(() => w.ctx(w.b).mayDrive(w.byId('free')))).toBeNull();
  });

  it('a hold whose central is gone is dropped, though its turn still runs', () => {
    const holds = createGlobalHolds();
    const s = makeSession('s', { terminalId: 't', status: 'working', promptHistory: [{ text: 'x', timestamp: NOW }] });
    holds.take(s, 'a', NOW);
    expect(holds.holder(s, NOW, () => false)).toBeNull();
    expect(holds.holder(s, NOW, () => true)).toBeNull();
  });

  it('a hold is for the turn it wrote into or began: never a later one', () => {
    const at = (status: 'idle' | 'working', prompts: number[], stops: number[] = []) =>
      makeSession('s', { terminalId: 't', status, promptHistory: prompts.map((timestamp) => ({ text: 'x', timestamp })), events: stops.map((timestamp) => ({ type: 'Stop', detail: '', timestamp })) });
    const held = (status: 'idle' | 'working') => {
      const holds = createGlobalHolds();
      holds.take(at(status, [1]), 'a', NOW);
      return (s: Session, now: number) => holds.holder(s, now, () => true);
    };
    const H = 3_600_000;
    // The turn its prompt began, taken a little late too.
    expect(held('idle')(at('working', [1, NOW + 50_000]), NOW + H)).toBe('a');
    // Two hours on, the person's own turn.
    expect(held('idle')(at('working', [1, NOW + 2 * H], [NOW + 9]), NOW + 2 * H + 1)).toBeNull();
    expect(held('idle')(at('working', [1, NOW + 2 * H], [NOW + 2 * H - 5]), NOW + 2 * H + 1)).toBeNull();
    // Written into a running turn: for as long as it runs, and for the one that follows at once (its queued prompt).
    expect(held('working')(at('working', [1]), NOW + H)).toBe('a');
    expect(held('working')(at('working', [1, NOW + H], [NOW + H - 5]), NOW + H + 1)).toBe('a');
    // Not the one the person starts later, nor the second one after.
    expect(held('working')(at('working', [1, NOW + 2 * H], [NOW + H]), NOW + 2 * H + 1)).toBeNull();
    expect(held('working')(at('working', [1, NOW + H, NOW + 2 * H], [NOW + H - 5, NOW + 2 * H - 5]), NOW + 2 * H)).toBeNull();
    expect(held('working')(at('idle', [1], [NOW + H]), NOW + H)).toBeNull();
  });

  it('a hold follows the terminal, whatever the card’s id', () => {
    const holds = createGlobalHolds();
    holds.take(makeSession('term-1', { terminalId: 'term-1' }), 'a', NOW);
    expect(holds.holder(makeSession('uuid', { terminalId: 'term-1' }), NOW + 1, () => true)).toBe('a');
    expect(holds.holder(makeSession('uuid', { terminalId: 'term-1', status: 'idle' }), NOW + HOLD_MS, () => true)).toBeNull();
  });
});

describe('another global central', () => {
  it('is never typed into, handed work, edited, relaunched or ended', () => {
    const w = world();
    const ctx = w.ctx(w.a);
    const other = w.byId('card-b');
    expect(codeOf(() => ctx.mayDrive(other))).toBe('INVALID');
    expect(codeOf(() => ctx.mayDrive(other, { handOffTo: w.b }))).toBe('INVALID');
    expect(codeOf(() => ctx.mayEdit(other))).toBe('INVALID');
    expect(codeOf(() => ctx.mayEnd(other))).toBe('INVALID');
    w.set('card-b', { status: 'ended' });
    expect(codeOf(() => ctx.mayRelaunch(w.byId('card-b')))).toBe('INVALID');
  });

  it('keeps its own workers: the other may read and fork one, nothing else', () => {
    const w = world();
    const ctx = w.ctx(w.b);
    expect(codeOf(() => ctx.mayDrive(w.byId('as')))).toBe('DENIED');
    expect(codeOf(() => ctx.mayEdit(w.byId('as')))).toBe('DENIED');
    expect(codeOf(() => ctx.mayEnd(w.byId('as')))).toBe('DENIED');
    expect(codeOf(() => ctx.mayEdit(w.byId('as'), { asSource: true }))).toBeNull();
    w.set('as', { status: 'ended' });
    expect(codeOf(() => ctx.mayRelaunch(w.byId('as')))).toBe('DENIED');
    expect(codeOf(() => w.ctx(w.a).mayRelaunch(w.byId('as')))).toBeNull();
  });

  it('a global central acts on a room central’s worker as before', () => {
    const w = world();
    w.workers.add({ centralId: w.r.centralId, terminalId: 't-free', openedAt: NOW, folder: '/a', cli: 'claude' });
    expect(codeOf(() => w.ctx(w.a).mayDrive(w.byId('free')))).toBeNull();
  });

  it('a worker restored before its own global central is that central’s for five minutes', () => {
    const w = world();
    const OTHER = 'central-not-back-yet';
    installCentralBook({ fresh: false, named: () => [], get: (id) => (id === OTHER ? { kind: 'global', name: 'Late' } : null), save: () => {} });
    try {
      w.workers.restore({ centralId: OTHER, terminalId: 't-free', openedAt: NOW, folder: '/a', cli: 'claude' });
      expect(codeOf(() => w.ctx(w.b).mayDrive(w.byId('free')))).toBe('DENIED');
      w.pass(5 * 60_000);
      expect(codeOf(() => w.ctx(w.b).mayDrive(w.byId('free')))).toBeNull();
    } finally {
      installCentralBook(null);
    }
  });

  it.each([['not restored', 'global', false], ['a room central’s', 'room', true]] as const)('%s: a worker of a central that is gone is anyone’s', (_n, kind, restored) => {
    const w = world();
    installCentralBook({ fresh: false, named: () => [], get: () => ({ kind, name: null }), save: () => {} });
    try {
      const worker = { centralId: 'gone', terminalId: 't-free', openedAt: NOW, folder: '/a', cli: 'claude' as const };
      if (restored) w.workers.restore(worker);
      else w.workers.add(worker);
      expect(codeOf(() => w.ctx(w.b).mayDrive(w.byId('free')))).toBeNull();
    } finally {
      installCentralBook(null);
    }
  });

  it('a room central acts on a global central’s worker as before', () => {
    const w = world();
    expect(codeOf(() => w.ctx(w.r).mayDrive(w.byId('as')))).toBeNull();
  });
});

describe('what hangs on another global central’s sessions', () => {
  const run = async (tools: readonly ToolDef[], name: string, args: object, ctx: ToolContext): Promise<string | null> => {
    const tool = tools.find((t) => t.name === name)!;
    try {
      await (tool.confirm ?? tool.run)(args as never, ctx);
      return null;
    } catch (err) {
      return err instanceof ToolError ? err.code : 'threw';
    }
  };
  const ALERT = { id: 'al', key: 'k', sessionId: 'free', message: 'm', count: 1, raisedAt: 1, updatedAt: 1 };

  it.each(['as', 'card-a'])('%s: no note, alert or level of its room', async (id) => {
    const w = world();
    const ctx = w.ctx(w.b);
    expect(await run(noteTools, 'note_add', { sessionId: id, markdown: 'x' }, ctx)).toBe('DENIED');
    expect(await run(noteTools, 'note_update', { sessionId: id, noteId: 1, markdown: 'x' }, ctx)).toBe('DENIED');
    expect(await run(noteTools, 'note_attach_media', { sessionId: id, path: '~/x.png' }, ctx)).toBe('DENIED');
    expect(await run([noteDeleteTool], 'note_delete', { sessionId: id, noteId: 1 }, ctx)).toBe('DENIED');
    await expect(Promise.resolve().then(() => noteDeleteTool.run({ sessionId: id, noteId: 1 } as never, ctx))).rejects.toMatchObject({ code: 'DENIED' });
    expect(await run(alertTools, 'alert_raise', { id, key: 'k', message: 'm' }, ctx)).toBe('DENIED');
  });

  it('a room that holds one keeps its level; a room without one does not refuse', () => {
    const w = world();
    expect(codeOf(() => w.ctx(w.b).mayTouch(w.byId('as')))).toBe('DENIED');
    expect(codeOf(() => w.ctx(w.b).mayTouch(w.byId('free')))).toBeNull();
    expect(codeOf(() => w.ctx(w.b).mayTouch(w.byId('card-b')))).toBeNull();
    expect(codeOf(() => w.ctx(w.a).mayTouch(w.byId('as')))).toBeNull();
    expect(codeOf(() => w.ctx(w.r).mayTouch(w.byId('as')))).toBeNull();
    expect(codeOf(() => w.ctx(w.r).mayTouch(w.byId('card-a')))).toBeNull();
  });

  it('room_set_alert_level is refused for such a room', async () => {
    const w = world();
    expect(await run(roomWriteTools, 'room_set_alert_level', { roomId: 'r1', level: 'silent' }, w.ctx(w.b))).toBe('DENIED');
  });

  it('only the one that raised an alert, or the person, dismisses it', async () => {
    const w = world();
    const post = vi.fn(async () => ok({}));
    const withAlerts = (alerts: object[], c = w.b) => {
      const ctx = w.ctx(c);
      return { ...ctx, client: { ...ctx.client, get: async () => ok({ alerts }), post } } as unknown as ToolContext;
    };
    expect(await run(alertTools, 'alert_dismiss', { id: 'al' }, withAlerts([{ ...ALERT, centralId: w.a.centralId }]))).toBe('DENIED');
    expect(await run(alertTools, 'alert_dismiss', { id: 'al' }, withAlerts([{ ...ALERT, centralId: w.r.centralId, sessionId: 'as' }]))).toBe('DENIED');
    expect(post).not.toHaveBeenCalled();
    expect(await run(alertTools, 'alert_dismiss', { id: 'al' }, withAlerts([{ ...ALERT, centralId: w.r.centralId }]))).toBeNull();
    expect(await run(alertTools, 'alert_dismiss', { id: 'al' }, withAlerts([{ ...ALERT, centralId: w.b.centralId }]))).toBeNull();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it.each(['mayRelaunch', 'mayEnd'] as const)('%s holds the session too', (rail) => {
    const w = world();
    w.set('free', { status: rail === 'mayRelaunch' ? 'ended' : 'waiting' });
    expect(codeOf(() => w.ctx(w.a)[rail](w.byId('free')))).toBeNull();
    expect(codeOf(() => w.ctx(w.b)[rail](w.byId('free')))).toBe('BUSY');
  });
});

describe('who is who', () => {
  it('a task says which global central sent it', async () => {
    const w = world();
    const ctx = w.ctx(w.b);
    ctx.mayDrive(w.byId('free'));
    const task = ctx.ledger.create({ central: ctx.central, session: w.byId('free'), task: 'go' });
    await vi.waitFor(() => expect(w.t.ledgerDeps.submits).toHaveLength(1));
    expect(w.t.ledgerDeps.submits[0].text).toContain(`[AASC · task ${task.taskId} from ★ global "Research"] go`);
  });

  it('scope_get and central_list give the names', async () => {
    const w = world();
    const tool = (n: string) => centralTools.find((t) => t.name === n)!;
    const scope = await tool('scope_get').run({}, w.ctx(w.a));
    expect(scope.data).toMatchObject({ name: 'Content', ownWorkers: { totalMax: LIVE_WORKERS_TOTAL_DEFAULT } });
    expect(scope.summary).toContain('Content');
    const list = await tool('central_list').run({}, w.ctx(w.a));
    expect((list.data as { centrals: { name: string | null }[] }).centrals.map((c) => c.name)).toEqual(['Content', 'Research', null]);
    expect(list.summary).toContain('Research');
  });
});

describe('the machine-wide ceiling', () => {
  it.each<[unknown, number]>([[undefined, 40], [3, 3], [2.9, 2], [0, 40], [-1, 40], ['9', 40], [1_000, 100]])('%s reads as %s', (value, want) => {
    expect(totalWorkerCap({ maxLiveWorkersTotal: value } as never)).toBe(want);
  });

  it('counts every central’s live workers, not ended ones', () => {
    const w = world();
    w.workers.add({ centralId: w.b.centralId, terminalId: 't-free', openedAt: NOW, folder: '/a', cli: 'claude' });
    expect(w.workers.liveTotal([w.byId('as'), w.byId('free'), w.byId('card-a')], () => true)).toBe(2);
    expect(w.workers.liveTotal([{ ...w.byId('as'), status: 'ended' }, w.byId('free')], () => true)).toBe(1);
    expect(w.workers.liveTotal([w.byId('as'), w.byId('free')], (id) => id !== w.a.centralId)).toBe(w.workers.ownerOf(w.byId('free')) === null ? 0 : 1);
  });
});

describe('short ids in every answer', () => {
  it('no tool answers with the fixed 8 characters, which two sessions opened together share', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const dir = new URL('../../server/mcp/tools/', import.meta.url);
    const found = readdirSync(dir).filter((f) => /shortId: (?:[\w.]+ === (?:null|undefined) \? null : )?(?:shortIdOf\(|(?:q\.)?card\.shortId)/.test(readFileSync(new URL(f, dir), 'utf8')));
    expect(found).toEqual([]);
  });
});
