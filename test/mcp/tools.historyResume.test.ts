// test/mcp/tools.historyResume.test.ts — session_resume of a session that is only in the history: what is asked of the
// person, what is never opened, and what the route is sent. Every read of a row, a file or a process is a stand-in.
import { installStableIds } from '../../server/stableIds.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../src/types/session.js';
import type { OpenWorkerDeps } from '../../server/mcp/openWorker.js';
import { createWorkerRegistry } from '../../server/mcp/workers.js';
import type { CentralRecord } from '../../server/mcp/types.js';
import { ToolError } from '../../server/mcp/types.js';
import { allTools } from '../../server/mcp/registry.js';
import { fail, makeCentral, makeCtx, makeRoom, makeSession, NOW, ok, type CtxOptions } from './toolHarness.js';

const seam = vi.hoisted(() => ({ open: null as unknown, history: {} as Record<string, unknown> }));
vi.mock('../../server/mcp/workerDeps.js', () => ({ openWorkerDepsFor: () => seam.open }));
vi.mock('../../server/mcp/historyDeps.js', () => ({ historyDeps: () => seam.history }));

const HOME = '/home/u';
const PROJ = `${HOME}/code/app`;
const ID = '01a22e0d-b68d-7f92-8779-89dc3935fb91';
const CODEX_FULL = { sandbox: 'danger-full-access', approval: 'never', network: true, extraRoots: false, reviewer: 'user' };
const CODEX_READ = { sandbox: 'read-only', approval: 'never', network: false, extraRoots: false, reviewer: 'user' };

const claude = (over: object = {}) => ({ cli: 'claude', command: 'claude', workingDir: PROJ, permissionMode: 'default', fileId: '1:2:3', codexMode: null, ...over });
const codex = (over: object = {}) => ({ cli: 'codex', command: 'codex', workingDir: PROJ, lastDir: PROJ, fileId: '1:2:3', codexMode: CODEX_FULL, ...over });
const row = (over: object = {}) => ({ id: ID, title: 'Channels View Analysis', project_path: PROJ, source: 'ssh', ...over });

interface Opts extends Partial<CtxOptions> {
  mode?: string | null;
  history?: object;
  deps?: Partial<OpenWorkerDeps>;
}
let posts: Array<{ path: string; body?: unknown }> = [];

function world(o: Opts = {}) {
  const central: CentralRecord = o.central ?? makeCentral('global', null, { terminalId: 'term-c' });
  const card: Session = makeSession('card-c', {
    terminalId: 'term-c', status: 'waiting', permissionMode: o.mode === undefined ? 'auto' : o.mode,
    central: { centralId: central.centralId, kind: central.kind, scopeRef: central.scopeRef },
  });
  const workers = createWorkerRegistry({ controller: () => null });
  let allowed = true;
  const h = makeCtx({
    ...o, central, workers, sessions: [card, ...(o.sessions ?? [])], allowedByPerson: () => allowed,
    routes: { [`POST /sessions/${ID}/resume`]: () => ok({ ok: true, terminalId: 'term-new', newTerminal: true }), 'POST /rooms/ops': () => ok({ ok: true }), ...o.routes },
  });
  seam.open = {
    knownProjects: async () => [PROJ], home: HOME, realpath: async (p: string) => p, planWindowPct: () => null,
    codexConfig: async () => ({ sandbox: null, approval: null, network: false, extraRoots: false, reviewer: 'user', projectCode: false }),
    codexTurn: async () => null, codexCwd: async () => PROJ, now: () => NOW, workers, ...o.deps,
  };
  seam.history = { row: async () => row(), plan: async () => claude(), launch: () => ({ kind: 'session', handsOff: false, permissionMode: null }), wasCentral: async () => false, running: async () => false, ...o.history };
  const sent = () => (posts = h.client.calls.filter((c) => c.method === 'POST') as never);
  return { ...h, central, sent, notAllowed: () => { allowed = false; } };
}
const tool = () => allTools().find((t) => t.name === 'session_resume')!;
type Ctx = ReturnType<typeof makeCtx>['ctx'];
const ask = async (ctx: Ctx, over: object = {}) => tool().confirm!({ id: ID, ...over } as never, ctx);
/** As the gate runs it: asked (and judged) again, then run, in one context. */
const run = async (ctx: Ctx, over: object = {}) => {
  await ask(ctx, over);
  return runOnly(ctx, over);
};
const runOnly = async (ctx: Ctx, over: object = {}) => (await tool().run({ id: ID, ...over } as never, ctx)) as { data: Record<string, unknown>; summary: string };
const refusal = async (p: Promise<unknown>): Promise<ToolError> => p.then(() => { throw new Error('it was not refused'); }, (e: unknown) => {
  if (!(e instanceof ToolError)) throw e;
  return e;
});
beforeEach(() => { posts = []; });

describe('a history session is asked for, every time', () => {
  it('shows its title, folder, CLI and permission mode', async () => {
    const w = world();
    const card = await ask(w.ctx);
    const said = `${card?.summary} ${card?.detail}`;
    for (const part of ['Channels View Analysis', PROJ, 'Claude', 'default']) expect(said).toContain(part);
    expect(card?.summary).not.toContain('Channels');
    expect(w.sent()).toEqual([]);
  });

  it('Codex: its sandbox and approval, and that the person’s allow rules still apply', async () => {
    const card = await ask(world({ history: { plan: async () => codex() } }).ctx);
    expect(card?.detail).toMatch(/danger-full-access.*never/);
    expect(card?.detail).toMatch(/allow rules/i);
  });

  it('a row from before AASC kept how it ran says so', async () => {
    expect((await ask(world({ history: { launch: () => null } }).ctx))?.detail).toMatch(/not recorded/);
    expect((await ask(world().ctx))?.detail).not.toMatch(/not recorded/);
  });

  it('the fingerprint is another for another file, folder, mode, room or pin', async () => {
    const of = async (o: Opts, args: object = {}): Promise<unknown> => (await ask(world(o).ctx, args))?.fingerprint;
    const rooms = [makeRoom('r1', [], 'Work')];
    const all = [
      await of({}), await of({ history: { plan: async () => claude({ fileId: '9' }) } }), await of({ history: { plan: async () => claude({ workingDir: `${PROJ}/b` }) } }),
      await of({ history: { plan: async () => claude({ permissionMode: 'plan' }) } }), await of({}, { pinned: true }), await of({ rooms }, { room: 'Work' }),
      await of({ history: { row: async () => row({ title: 'Other' }) } }),
    ];
    expect(new Set(all).size).toBe(all.length);
    expect(all.every((f) => typeof f === 'string')).toBe(true);
  });

  it('nothing opens when the person did not allow it', async () => {
    const w = world();
    w.notAllowed();
    expect((await refusal(run(w.ctx))).code).toBe('INVALID');
    expect(w.sent()).toEqual([]);
  });
});

describe('by a worker’s stable id', () => {
  const W = 'W-abcd1234';
  beforeEach(() => installStableIds({ idOf: (c) => (c.sessionId === ID ? W : null), sessionOf: (w) => (w === W ? ID : null) }));
  afterEach(() => installStableIds(null));

  it('is the conversation it names: asked, opened and told back', async () => {
    const w = world();
    expect(await ask(w.ctx, { id: W })).not.toBeNull();
    const out = await runOnly(w.ctx, { id: W });
    expect(w.sent()[0].path).toContain(ID);
    expect(out.data).toMatchObject({ conversationId: ID, stableId: W });
  });

  it('one nobody has is not found', async () => {
    expect((await refusal(runOnly(world().ctx, { id: 'W-zzzzzzzz' }))).code).toBe('NOT_FOUND');
  });
});

describe('what runs is what was shown', () => {
  it.each<[string, Opts]>([
    ['the mode', { history: { plan: async () => claude({ permissionMode: 'acceptEdits' }) } }],
    ['the file', { history: { plan: async () => claude({ fileId: '9:9:9' }) } }],
    ['the folder', { history: { plan: async () => claude({ workingDir: `${PROJ}/other` }) } }],
    ['the title', { history: { row: async () => row({ title: 'Another' }) } }],
    ['the model', { history: { plan: async () => claude({ model: 'sonnet' }) } }],
    ['the effort', { history: { plan: async () => claude({ effortLevel: 'max' }) } }],
  ])('%s changed between the last check and the run: nothing opens', async (_n, changed) => {
    const w = world();
    await ask(w.ctx);
    Object.assign(seam.history, changed.history);
    expect((await refusal(runOnly(w.ctx))).code).toBe('INVALID');
    expect(w.sent()).toEqual([]);
  });

  it('a run nobody was asked for opens nothing', async () => {
    const w = world();
    expect((await refusal(runOnly(w.ctx))).code).toBe('INVALID');
    expect(w.sent()).toEqual([]);
  });

  it('a title that fills the card hides neither the folder nor the mode', async () => {
    const card = await ask(world({ history: { row: async () => row({ title: 'x'.repeat(5000) }) } }).ctx);
    expect(card!.detail!.length).toBeLessThan(1500);
    expect(card!.detail).toContain(PROJ);
  });

  it('Codex: every part that makes it looser is shown', async () => {
    const card = await ask(world({ mode: 'bypassPermissions', history: { plan: async () => codex({ codexMode: CODEX_READ }) }, deps: { codexConfig: async () => ({ sandbox: null, approval: null, network: false, extraRoots: true, reviewer: 'user', projectCode: true }) } }).ctx);
    expect(card?.detail).toMatch(/project.*outside the sandbox/i);
    expect(card?.detail).toContain('bypassPermissions');
  });
});

describe('what it opens', () => {
  it('the mode it ran in, when the central may', async () => {
    const w = world();
    const r = await run(w.ctx, { pinned: true, remark: 'weekly' });
    expect(w.sent()).toEqual([{ method: 'POST', path: `/sessions/${ID}/resume`, body: { history: { cli: 'claude', folder: PROJ, fileId: '1:2:3', title: 'Channels View Analysis', model: null, effort: null, permissionMode: 'default', pinned: true, remark: 'weekly' } } }]);
    expect(r.data).toMatchObject({ sessionId: 'term-new', terminalId: 'term-new', conversationId: ID, own: false, permissionMode: 'default' });
  });

  it.each([
    ['default', 'bypassPermissions'],
    ['plan', 'auto'],
    ['auto', 'bypassPermissions'],
    ['auto', 'plan'],
    ['bypassPermissions', 'bypassPermissions'],
  ])('a %s central and a session in %s: the mode it ran in, never tightened (no cap since Dec 24 2026)', async (mode, was) => {
    const w = world({ mode, history: { plan: async () => claude({ permissionMode: was }) } });
    const card = await ask(w.ctx);
    const r = await run(w.ctx);
    expect((w.sent()[0].body as { history: { permissionMode: string } }).history.permissionMode).toBe(was);
    expect(card?.detail).not.toMatch(/tighten/i);
    expect(r.data).not.toHaveProperty('tightened');
  });

  it.each([
    ['auto', CODEX_FULL, 'danger-full-access', 'never'],
    ['auto', CODEX_READ, 'read-only', 'never'],
    ['plan', CODEX_FULL, 'danger-full-access', 'never'],
    ['default', CODEX_FULL, 'danger-full-access', 'never'],
    ['bypassPermissions', CODEX_FULL, 'danger-full-access', 'never'],
  ])('a %s central and Codex in %j: its own %s / %s', async (mode, codexMode, sandbox, approval) => {
    const w = world({ mode, history: { plan: async () => codex({ codexMode }) } });
    await run(w.ctx);
    expect(w.sent()[0].body).toMatchObject({ history: { cli: 'codex', permissionMode: null, codex: { sandbox, approval } } });
  });

  it('a room by name, and a room central’s own room', async () => {
    const rooms = [makeRoom('r1', [], 'Work')];
    const w = world({ rooms });
    await run(w.ctx, { room: 'Work' });
    expect(w.sent()[1]).toMatchObject({ path: '/rooms/ops', body: { type: 'move', sessionId: 'term-new', roomId: 'r1' } });
    expect((await refusal(run(world({ rooms }).ctx, { room: 'Nope' }))).code).toBe('NOT_FOUND');
    const inRoom = makeSession('in-room-1', { projectPath: PROJ });
    const rw = world({ central: makeCentral('room', 'r1', { terminalId: 'term-c' }), rooms: [makeRoom('r1', ['in-room-1'], 'Work')], sessions: [inRoom] });
    await run(rw.ctx);
    expect(rw.sent()[1]).toMatchObject({ body: { roomId: 'r1' } });
  });

  it('a folder AASC does not know is the person’s to trust', async () => {
    const w = world({ deps: { knownProjects: async () => [] } });
    await run(w.ctx);
    expect(w.sent()[0].body).toMatchObject({ history: { autoConfirmTrust: false } });
  });

  it('is not one of the central’s own sessions, and counts against its minute', async () => {
    const w = world();
    for (let i = 0; i < 10; i += 1) await run(w.ctx);
    expect((await refusal(run(w.ctx))).code).toBe('BUDGET');
    expect(w.sent()).toHaveLength(10);
  });

  it('the activity row names the conversation and the new card, not the title', async () => {
    const r = (await run(world().ctx)) as unknown as { activity: Array<{ summary: string; targetSessionId: string; detail: unknown }> };
    expect(r.activity[0]).toMatchObject({ targetSessionId: 'term-new', detail: { sourceSessionId: ID } });
    expect(JSON.stringify(r.activity)).not.toContain('Channels');
  });
});

describe('already running: that card, and nothing opens', () => {
  it.each<[string, Opts]>([
    ['under its own id', { sessions: [makeSession(ID, { status: 'working', projectPath: PROJ })] }],
    ['a card a restore resumed it in', { sessions: [makeSession('term-9', { status: 'idle', projectPath: PROJ, launchResumeId: ID })] }],
    ['an alias', { sessions: [makeSession('term-9', { status: 'idle', projectPath: PROJ })], aliases: { [ID]: 'term-9' } }],
  ])('%s', async (_n, o) => {
    const w = world(o);
    expect(await ask(w.ctx)).toBeNull();
    const r = await run(w.ctx);
    expect(r.data).toMatchObject({ alreadyRunning: true, sessionId: o.sessions![0].sessionId });
    expect(w.sent()).toEqual([]);
  });

  it('a card outside the scope is not told', async () => {
    const central = makeCentral('project', PROJ, { terminalId: 'term-c' });
    const w = world({ central, sessions: [makeSession('term-9', { status: 'idle', projectPath: `${HOME}/other`, launchResumeId: ID })] });
    const err = await refusal(run(w.ctx));
    expect(err.code).toBe('NOT_IN_SCOPE');
    expect(`${err.message}${err.hint}`).not.toContain('term-9');
  });

  it('the route found it running meanwhile', async () => {
    const w = world({ routes: { [`POST /sessions/${ID}/resume`]: () => { w.sessions.push(makeSession('term-5', { status: 'idle', projectPath: PROJ })); return ok({ ok: true, alreadyRunning: true, sessionId: 'term-5' }); } } });
    expect((await run(w.ctx)).data).toMatchObject({ alreadyRunning: true, sessionId: 'term-5' });
  });

  it('the route found it running meanwhile, outside the scope: the card is not told', async () => {
    const central = makeCentral('project', PROJ, { terminalId: 'term-c' });
    const out = makeSession('term-5', { status: 'idle', projectPath: `${HOME}/other` });
    const w = world({ central, sessions: [out], routes: { [`POST /sessions/${ID}/resume`]: () => ok({ ok: true, alreadyRunning: true, sessionId: 'term-5' }) } });
    const err = await refusal(run(w.ctx));
    expect(err.code).toBe('NOT_IN_SCOPE');
    expect(`${err.message}${err.hint}`).not.toContain('term-5');
  });

  it('an external Codex card in that folder may be running it', async () => {
    const ext = makeSession('external-7', { status: 'idle', projectPath: PROJ, cliSource: 'codex', isExternal: true });
    expect((await refusal(ask(world({ sessions: [ext], history: { plan: async () => codex() } }).ctx))).code).toBe('UNAVAILABLE');
    expect(await ask(world({ sessions: [ext] }).ctx)).not.toBeNull();
  });

  it('a process that names it and has no card is refused', async () => {
    for (const running of [true, null]) {
      const w = world({ history: { running: async () => running } });
      expect((await refusal(ask(w.ctx))).code).toBe('UNAVAILABLE');
    }
  });
});

describe('never opened, and never even asked for', () => {
  const launch = (over: object) => ({ launch: () => ({ kind: 'session', handsOff: false, permissionMode: null, ...over }) });
  it.each<[string, Opts, string]>([
    ['no such row', { history: { row: async () => null } }, 'NOT_FOUND'],
    ['hands-off', { history: launch({ handsOff: true }) }, 'HANDS_OFF'],
    ['a central', { history: launch({ kind: 'central' }) }, 'DENIED'],
    ['a central from before the record', { history: { launch: () => null, wasCentral: async () => true } }, 'DENIED'],
    ['an SSH session', { history: launch({ kind: 'ssh' }) }, 'DENIED'],
    ['an AI popup', { history: launch({ kind: 'popup' }) }, 'DENIED'],
    ['a subagent', { history: launch({ kind: 'subagent' }) }, 'DENIED'],
    ['a record that cannot be read', { history: { launch: () => { throw new Error('disk'); } } }, 'UNAVAILABLE'],
    ['no conversation file', { history: { plan: async () => null } }, 'NO_CONVERSATION'],
    ['Claude in no known mode', { history: { plan: async () => claude({ permissionMode: undefined }) } }, 'UNAVAILABLE'],
    ['Claude in a mode AASC does not know', { history: { plan: async () => claude({ permissionMode: 'yolo' }) } }, 'UNAVAILABLE'],
    ['Claude in a mode named like a built-in', { history: { plan: async () => claude({ permissionMode: 'constructor' }) } }, 'UNAVAILABLE'],
    ['Codex in no known mode', { history: { plan: async () => codex({ codexMode: null }) } }, 'UNAVAILABLE'],
    ['a Codex config that cannot be read', { history: { plan: async () => codex() }, deps: { codexConfig: async () => null } }, 'UNAVAILABLE'],
    ['a title that would be a flag', { history: { row: async () => row({ title: 'x --yolo' }) } }, 'INVALID'],
    ['a title with shell syntax', { history: { row: async () => row({ title: 'a$(b)' }) } }, 'INVALID'],
    ['a model that would be a flag', { history: { plan: async () => claude({ model: '--yolo' }) } }, 'INVALID'],
    ['a folder outside home', { history: { plan: async () => claude({ workingDir: '/etc' }) } }, 'DENIED'],
    ['a folder that is a link to outside home', { deps: { realpath: async () => '/etc' } }, 'DENIED'],
    ['a folder that is gone', { deps: { realpath: async () => { throw new Error('ENOENT'); } } }, 'INVALID'],
    ['the plan window used up', { deps: { planWindowPct: () => 99 } }, 'BUDGET'],
    ['Codex that last ran elsewhere than it opens', { history: { plan: async () => codex() }, deps: { codexCwd: async () => `${HOME}/x` } }, 'UNAVAILABLE'],
  ])('%s', async (_n, o, code) => {
    const w = world(o);
    const err = await refusal(ask(w.ctx));
    expect(err.code).toBe(code);
    expect(`${err.message} ${err.hint ?? ''}`).not.toMatch(/yolo|Channels|\/etc/);
    expect((await refusal(run(world(o).ctx))).code).toBe(code);
    expect(w.sent()).toEqual([]);
  });

  it('one a central’s task holds', async () => {
    const w = world();
    const held = { ...w.ctx, ledger: { ...w.ctx.ledger, isLocked: (id: string) => id === ID } };
    expect((await refusal(ask(held))).code).toBe('BUSY');
  });

  it('a Codex central: the conversation keeps every part of its own mode, even one the central lacks', async () => {
    // It writes with the network off; the row ran with it on: it goes back with it on.
    const own = { sandbox: 'workspace-write', approval: 'never', network: false, extraRoots: false, reviewer: 'user' } as const;
    const w = world({ mode: 'bypassPermissions', central: makeCentral('global', null, { terminalId: 'term-c', cli: 'codex' }), history: { plan: async () => codex({ codexMode: { ...own, network: true } }) }, deps: { codexTurn: async () => own } });
    await run(w.ctx);
    expect(w.sent()[0].body).toMatchObject({ history: { codex: { network: true, sandbox: 'workspace-write', approval: 'never' } } });
  });

  it('a project that runs its own code is resumed too, and the card says so', async () => {
    const w = world({ history: { plan: async () => codex() }, deps: { codexConfig: async () => ({ sandbox: null, approval: null, network: false, extraRoots: false, reviewer: 'user', projectCode: true }) } });
    expect((await ask(w.ctx))?.detail).toMatch(/project.*outside the sandbox/i);
    await runOnly(w.ctx);
    expect(w.sent()[0].body).toMatchObject({ history: { codex: { projectCode: true } } });
  });

  it('a Codex config that cannot be read is told as a mode AASC does not know', async () => {
    const err = await refusal(ask(world({ history: { plan: async () => codex() }, deps: { codexConfig: async () => null } }).ctx));
    expect(err.message).toMatch(/does not know the permission mode/);
  });

  it('Codex opens in the folder it last ran in, and where it was launched is judged too', async () => {
    const w = world({ history: { plan: async () => codex({ lastDir: `${PROJ}/api` }) }, deps: { codexCwd: async () => `${PROJ}/api` } });
    await run(w.ctx);
    expect(w.sent()[0].body).toMatchObject({ history: { folder: `${PROJ}/api` } });
    const out = world({ history: { plan: async () => codex({ workingDir: '/etc' }) } });
    expect((await refusal(ask(out.ctx))).code).toBe('DENIED');
  });

  it('a project central resumes what ran in its own folder only', async () => {
    const central = makeCentral('project', PROJ, { terminalId: 'term-c' });
    expect((await refusal(ask(world({ central, history: { row: async () => row({ project_path: `${HOME}/other` }) } }).ctx))).code).toBe('NOT_FOUND');
    expect((await refusal(ask(world({ central, history: { plan: async () => claude({ workingDir: `${HOME}/other` }) } }).ctx))).code).toBe('DENIED');
    expect(await ask(world({ central }).ctx)).not.toBeNull();
  });

  it('a room central only what ran in its sessions’ folders', async () => {
    const central = makeCentral('room', 'r1', { terminalId: 'term-c' });
    expect((await refusal(ask(world({ central, rooms: [makeRoom('r1', [], 'Work')] }).ctx))).code).toBe('NOT_FOUND');
  });

  it('a room central: what ran in its folder but opens in another', async () => {
    const central = makeCentral('room', 'r1', { terminalId: 'term-c' });
    const opts = { central, rooms: [makeRoom('r1', ['in-room-1'], 'Work')], sessions: [makeSession('in-room-1', { projectPath: PROJ })] };
    expect((await refusal(ask(world({ ...opts, history: { plan: async () => claude({ workingDir: `${HOME}/code/secret` }) } }).ctx))).code).toBe('DENIED');
    expect(await ask(world(opts).ctx)).not.toBeNull();
  });

  it.each([{ handsOff: true }, { isFloating: true }, { central: { centralId: 'c9', kind: 'global', scopeRef: null } }])('an ended card that resumed it and is %j', async (over) => {
    const card = makeSession('term-8', { status: 'ended', projectPath: PROJ, launchResumeId: ID, ...over } as never);
    expect(['HANDS_OFF', 'DENIED']).toContain((await refusal(ask(world({ sessions: [card] }).ctx))).code);
  });

  it('Codex whose last folder is not known', async () => {
    expect((await refusal(ask(world({ history: { plan: async () => codex({ lastDir: undefined }) } }).ctx))).code).toBe('UNAVAILABLE');
  });

  it('a short id is not a history id', async () => {
    const err = await refusal(run(world().ctx, { id: ID.slice(0, 8) }));
    expect(err.code).toBe('NOT_FOUND');
    expect(err.hint).toMatch(/full/i);
  });

  it('pin, room and remark belong to a history session, not to a card', async () => {
    const card = makeSession('ended-card-1', { status: 'ended', projectPath: PROJ, startupCommand: 'claude' });
    for (const over of [{ pinned: true }, { room: 'r' }, { remark: 'x' }]) {
      expect((await refusal(run(world({ sessions: [card] }).ctx, { id: 'ended-card-1', ...over }))).code).toBe('INVALID');
    }
  });

  it.each([
    [409, { code: 'NO_CONVERSATION' }, 'NO_CONVERSATION'],
    [409, { code: 'CHANGED' }, 'INVALID'],
    [409, { code: 'REFUSED' }, 'DENIED'],
    [409, { code: 'RUNNING' }, 'UNAVAILABLE'],
    [404, {}, 'NOT_FOUND'],
    [500, {}, 'UPSTREAM'],
  ])('the route’s %s %j is %s', async (status, body, code) => {
    const w = world({ routes: { [`POST /sessions/${ID}/resume`]: () => ({ ...(fail(status, 'x') as object), data: body }) as never } });
    expect((await refusal(run(w.ctx))).code).toBe(code);
  });
});
