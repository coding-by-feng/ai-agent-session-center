// test/mcp/workersRestored.test.ts — a worker AASC restored (Dec 2026): its central's again, but never closed without
// the person; a person's input ends it for good, kept on disk; its stable id is accepted where an id is.
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionLaunchStore, disownSession, installSessionLaunch, type SessionLaunchStore } from '../../server/sessionLaunch.js';
import { refOf, refsFor, resolveTarget } from '../../server/mcp/tools/define.js';
import { createWorkerRegistry, workersFor, type WorkerController } from '../../server/mcp/workers.js';
import { restoreWorker } from '../../server/mcp/workerRestore.js';
import { toSessionCard } from '../../server/mcp/scope.js';
import { ownIdleReason } from '../../server/mcp/ownIdle.js';
import { forgetTerminalHeard, noteTerminalHeard } from '../../server/heardTerminals.js';
import { watchPersonInput } from '../../server/mcp/personInput.js';
import { startIdleCleanup } from '../../server/mcp/cleanup.js';
import { fakeClient, makeCentral, makeCtx, dataOf, makeSession, NOW, ok, run, unheard } from './toolHarness.js';

vi.mock('../../server/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false } }));

const CONV = '01a22e4a-8d90-7000-8000-000000000001';
let db: DatabaseSync;
let store: SessionLaunchStore;
let held: WorkerController | null;
const restart = () => { store = createSessionLaunchStore(db as never); installSessionLaunch(store); };
const registry = () => createWorkerRegistry({ controller: () => held, ended: disownSession, opened: (w) => { store.opened(w.terminalId, w.centralId); } });
beforeEach(() => {
  db = new DatabaseSync(':memory:');
  store = createSessionLaunchStore(db as never);
  installSessionLaunch(store);
  held = null;
});
afterEach(() => { installSessionLaunch(null); db.close(); });

const restoredCard = (over = {}) => makeSession('term-2', { terminalId: 'term-2', launchResumeId: CONV, status: 'idle', lastActivityAt: NOW - 999 * 60_000, ...over });
function afterRestart() {
  registry().add({ centralId: 'c1', terminalId: CONV, openedAt: 1, folder: '/a', cli: 'codex' });
  restart();
  const workers = registry();
  const ask = { terminalId: 'term-2', conversationId: CONV, oldId: CONV, handsOff: false, folder: '/a', cli: 'codex' as const, now: NOW };
  return { workers, ask };
}

describe('a restored worker', () => {
  it('is its central’s again, marked restored, and counts no open', () => {
    const { workers, ask } = afterRestart();
    restoreWorker(ask, workers);
    expect(workers.isOwn('c1', restoredCard())).toBe(true);
    expect(workers.isOwn('c2', restoredCard())).toBe(false);
    expect(workers.isRestored(restoredCard())).toBe(true);
    expect(workers.opensSince('c1', 0)).toBe(0);
    expect(workers.liveCount('c1', [restoredCard()])).toBe(1);
  });

  it('that never had a prompt is found by the card’s old id', () => {
    const { workers, ask } = afterRestart();
    store.move(CONV, 'term-1');
    restart();
    restoreWorker({ ...ask, conversationId: null, oldId: 'term-1' }, workers);
    expect(workers.isOwn('c1', restoredCard({ launchResumeId: undefined }))).toBe(true);
    expect(store.get('term-2')?.stableId).toMatch(/^W-/);
  });

  it('is not its central’s when the restore says hands-off', () => {
    const { workers, ask } = afterRestart();
    restoreWorker({ ...ask, handsOff: true }, workers);
    expect(workers.ownerOf(restoredCard())).toBeNull();
  });

  it.each([{}, { pinned: true }])('idle clean-up never closes it, started or not (%j)', async (over) => {
    const { workers, ask } = afterRestart();
    restoreWorker(ask, workers);
    const del = vi.fn();
    const c = startIdleCleanup({
      workers, sessions: () => [restoredCard({ startHeard: false, startedAt: 1, ...over })], centrals: { byId: () => makeCentral('global', null, { centralId: 'c1' }) },
      client: () => { del(); return fakeClient({}); }, ledger: { isLocked: () => false }, queue: async () => ({ read: () => ({ items: [], automation: null }) }),
      activity: { logActivity: vi.fn() as never }, minutes: 30, now: () => NOW,
    });
    expect(await c.sweep()).toEqual([]);
    c.close();
    expect(del).not.toHaveBeenCalled();
  });

  it('closing or restarting it asks', async () => {
    const { workers, ask } = afterRestart();
    restoreWorker(ask, workers);
    const ctx = { central: makeCentral('global', null, { centralId: 'c1' }), workers, ledger: { isLocked: () => false } };
    expect(await ownIdleReason(ctx as never, restoredCard(), async () => [])).toBe('restored');
  });

  it('a person who types into it has it for good, after the next restart too', () => {
    const { workers, ask } = afterRestart();
    restoreWorker(ask, workers);
    held = { clientId: 'browser-1', lastActivityAt: NOW + 5, lastInputAt: NOW + 5 };
    expect(workers.ownerOf(restoredCard())).toBeNull();
    restart();
    const next = registry();
    held = null;
    restoreWorker({ ...ask, terminalId: 'term-3' }, next);
    expect(next.ownerOf(restoredCard({ terminalId: 'term-3' }))).toBeNull();
  });

  it('its terminal’s exit (AASC quitting) does not end it', () => {
    const { workers, ask } = afterRestart();
    const before = registry();
    before.add({ centralId: 'c1', terminalId: CONV, openedAt: 2, folder: '/a', cli: 'codex' });
    before.releaseCentral('c1');
    before.add({ centralId: 'c1', terminalId: CONV, openedAt: 2, folder: '/a', cli: 'codex' });
    before.release(CONV, 'exited');
    restart();
    restoreWorker(ask, workers);
    expect(workers.isOwn('c1', restoredCard())).toBe(true);
    // Another central's view says nothing of it.
    expect(workersFor(workers, 'c2').isRestored(restoredCard())).toBe(false);
    expect(workersFor(workers, 'c1').isRestored(restoredCard())).toBe(true);
  });
});

describe('what the review of Dec 2026 found', () => {
  const open = (terminalId = 'term-1') => {
    const workers = registry();
    store.save(makeSession(terminalId, { terminalId }));
    workers.add({ centralId: 'c1', terminalId, openedAt: 1, folder: '/a', cli: 'codex' });
    return workers;
  };
  const type = (workers: ReturnType<typeof registry>, card = makeSession('term-1', { terminalId: 'term-1' }), clientId = 'browser-1') => {
    let told: (id: string) => void = () => {};
    const stop = watchPersonInput({ onInput: (l) => { told = l; return () => {}; }, controller: () => held, cardOf: () => card, workers });
    held = { clientId, lastActivityAt: NOW, lastInputAt: NOW };
    told(card.sessionId);
    stop();
    held = null;
  };
  const claim = (id: string, terminalId = 'term-9') => { restart(); return store.claimRestored(id, terminalId); };

  it('input ends it when the registry had let go of it (its central was revoked)', () => {
    const workers = open();
    workers.releaseCentral('c1');
    type(workers);
    expect(claim('term-1')).toBeNull();
  });

  it('a central’s own input, or none, does not', () => {
    type(open(), undefined, 'mcp:c1');
    expect(claim('term-1')).toBe('c1');
  });

  it('input ends one restored with central sessions off too', () => {
    open();
    expect(claim('term-1', 'term-2')).toBe('c1');
    type(registry(), makeSession('term-1', { terminalId: 'term-2' }));
    expect(claim('term-1')).toBeNull();
  });

  it('hands-off on and off again never gives it back', () => {
    open();
    const s = makeSession('term-1', { terminalId: 'term-1' });
    store.setHandsOff({ ...s, handsOff: true }, true);
    store.setHandsOff(s, false);
    expect(claim('term-1')).toBeNull();
  });

  it('only what the run before left can be claimed, and once', () => {
    open();
    expect(store.claimRestored('term-1', 'term-9')).toBeNull();
    expect(claim('term-1')).toBe('c1');
    expect(store.claimRestored('term-1', 'term-10')).toBeNull();
  });

  it('a restore moves no record but an owned, unrestored one filed under its terminal', () => {
    store.save(makeSession('term-5', { terminalId: 'term-5', handsOff: true }));
    open('term-1');
    const ask = { terminalId: 'term-9', conversationId: null, handsOff: false, folder: '/a', cli: 'codex' as const, now: NOW };
    restoreWorker({ ...ask, oldId: 'term-5' }, registry());
    restoreWorker({ ...ask, oldId: 'term-1' }, registry());
    expect(store.get('term-5')?.handsOff).toBe(true);
    expect(store.get('term-1')?.openedBy).toBe('c1');
    expect(store.get('term-9')).toBeNull();
  });

  it('a restore moves nothing filed under a conversation’s id', () => {
    open('term-1');
    store.move('term-1', 'conv-x');
    restart();
    restoreWorker({ terminalId: 'term-9', conversationId: null, oldId: 'conv-x', handsOff: false, folder: '/a', cli: 'codex', now: NOW }, registry());
    expect(store.get('conv-x')?.openedBy).toBe('c1');
    expect(store.get('term-9')).toBeNull();
  });

  it('input adopts it at once: a central that types after the person does not get it back', () => {
    const workers = open();
    const card = makeSession('term-1', { terminalId: 'term-1' });
    type(workers, card);
    held = { clientId: 'mcp:c1', lastActivityAt: NOW, lastInputAt: NOW };
    expect(workers.ownerOf(card)).toBeNull();
    held = null;
  });

  it('a disown that failed is done at the next save', () => {
    const workers = open();
    db.exec("CREATE TRIGGER stuck BEFORE UPDATE ON session_launch BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    type(workers);
    expect(store.get('term-1')?.openedBy).toBe('c1');
    db.exec('DROP TRIGGER stuck');
    store.save(makeSession('other', { terminalId: 'term-7' }));
    expect(claim('term-1')).toBeNull();
  });

  it('a conversation with a past of its own is nobody’s when the worker switches to it', () => {
    store.save(makeSession('mine', { terminalId: 'term-0' }));
    open();
    store.move('term-1', 'mine');
    expect(store.get('mine')).toMatchObject({ openedBy: null, stableId: null });
  });

  it('its own conversation, saved before the move, is its central’s', () => {
    open();
    store.save(makeSession('conv', { terminalId: 'term-1' }));
    store.move('term-1', 'conv');
    expect(claim('conv')).toBe('c1');
  });

  it('an open noted after the first hook moved the record is kept with the conversation', () => {
    store.save(makeSession('term-1', { terminalId: 'term-1' }));
    store.save(makeSession('conv', { terminalId: 'term-1' }));
    store.move('term-1', 'conv');
    store.opened('term-1', 'c1');
    expect(store.get('term-1')).toBeNull();
    expect(claim('conv')).toBe('c1');
  });

  it('a close notes nothing for a session without a record', () => {
    store.closed('never-seen', { by: 'x', centralId: 'c1', why: 'y', at: 1 });
    expect(store.get('never-seen')).toBeNull();
  });

  it('a card filed under an id that looks like a stable one hides no worker', () => {
    open();
    const id = store.get('term-1')!.stableId!;
    const { ctx } = makeCtx({ central: makeCentral('global', null), sessions: [makeSession(id), makeSession('term-1', { terminalId: 'term-1' })] });
    expect(resolveTarget(ctx, id).sessionId).toBe('term-1');
  });
});

describe('references', () => {
  it('the stable id names the card, whatever id it has now', () => {
    const { workers, ask } = afterRestart();
    restoreWorker(ask, workers);
    const id = store.get(CONV)!.stableId!;
    const card = restoredCard();
    expect(toSessionCard(card, []).stableId).toBe(id);
    expect(toSessionCard(makeSession('plain'), []).stableId).toBeNull();
    const { ctx } = makeCtx({ central: makeCentral('global', null), sessions: [card, makeSession('other')] });
    expect(resolveTarget(ctx, id).sessionId).toBe('term-2');
    expect(() => resolveTarget(ctx, 'W-nothere1')).toThrow();
  });

  it('a stable id out of scope is refused', () => {
    const { workers, ask } = afterRestart();
    restoreWorker(ask, workers);
    const { ctx } = makeCtx({ central: makeCentral('project', '/elsewhere'), sessions: [restoredCard()] });
    expect(() => resolveTarget(ctx, store.get(CONV)!.stableId!)).toThrow(/scope/);
  });

  it('short ids that start alike grow until each names one session', () => {
    const ids = ['01a22e4b-711a-7000', '01a22e4b-72aa-7000', '01a22e4c-2352-7000', 'abc', 'term-1796000000001-aa', 'term-1796000000001-ab'];
    const ref = refsFor(ids.map((id) => makeSession(id)));
    expect(ids.map(ref)).toEqual(['01a22e4b-71', '01a22e4b-72', '01a22e4c', 'abc', 'term-1796000000001-aa', 'term-1796000000001-ab']);
    const { ctx } = makeCtx({ central: makeCentral('global', null), sessions: ids.map((id) => makeSession(id)) });
    for (const id of ids.filter((i) => i.length >= 6)) expect(resolveTarget(ctx, refOf(ctx)(id)).sessionId).toBe(id);
  });
});

describe('what the tools say', () => {
  const start = async (over: object) => (await dataOf<{ start: unknown }>('session_get', { id: 'term-2' }, makeCtx({ sessions: [unheard(restoredCard(over))] }).ctx)).start;

  it.each([
    [{ status: 'connecting' }, 'connecting', true],
    [{ startHeard: false, cliSource: 'codex' }, 'not-started', true],
    [{ startHeard: false, launchResumeId: undefined }, 'not-started', false],
    [{ terminalId: null }, 'no-terminal', true],
  ])('session_get.start of %j', async (over, state, conversationKept) => {
    expect(await start(over)).toMatchObject({ state, conversationKept, startsWhen: expect.any(String) });
  });

  it('a started session needs nothing', async () => {
    noteTerminalHeard('term-2');
    const got = await dataOf<{ start: unknown }>('session_get', { id: 'term-2' }, makeCtx({ sessions: [restoredCard()] }).ctx);
    forgetTerminalHeard('term-2');
    expect(got.start).toEqual({ state: 'started', conversationKept: true, startsWhen: null });
  });

  it('session_list shows its stable id and that it was restored', async () => {
    const { workers, ask } = afterRestart();
    restoreWorker(ask, workers);
    const list = await dataOf<{ sessions: unknown[] }>('session_list', {}, makeCtx({ central: makeCentral('global', null, { centralId: 'c1' }), sessions: [restoredCard()], workers: workers as never }).ctx);
    expect(list.sessions).toEqual([expect.objectContaining({ own: true, restored: true, stableId: store.get(CONV)!.stableId })]);
  });

  it('the idle clean-up’s reason is kept and history_get tells it', async () => {
    const workers = registry();
    workers.add({ centralId: 'c1', terminalId: 'term-5', openedAt: 1, folder: '/a', cli: 'claude' });
    const s = makeSession('done-1', { terminalId: 'term-5', status: 'idle', lastActivityAt: NOW - 31 * 60_000 });
    const c = startIdleCleanup({
      workers, sessions: () => [s], centrals: { byId: () => makeCentral('global', null, { centralId: 'c1' }) },
      client: () => fakeClient({ 'DELETE /sessions/done-1': ok({ ok: true }) }), ledger: { isLocked: () => false },
      queue: async () => ({ read: () => ({ items: [], automation: null }) }), activity: { logActivity: vi.fn() as never }, minutes: 30, now: () => NOW,
    });
    store.save(s);
    expect(await c.sweep()).toEqual(['done-1']);
    c.close();
    const { ctx } = makeCtx({ routes: { 'GET /db/sessions/done-1': ok({ session: { id: 'done-1', project_path: '/a' }, prompts: [], responses: [], tool_calls: [], events: [], notes: [] }) } });
    const got = await run('history_get', { id: 'done-1' }, ctx);
    expect(got.data).toMatchObject({ closed: { by: 'idle clean-up', centralId: 'c1', why: 'idle 30 min', at: NOW } });
    expect(got.summary).toContain('idle 30 min');
  });
});
