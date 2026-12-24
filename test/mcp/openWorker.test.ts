// test/mcp/openWorker.test.ts — the one way a central opens a session (server/mcp/openWorker.ts): the folder rules
// (the central's scope, the launch rule on the written and the real path), the permission mode (any mode as asked since
// the cap of Ruling P4-5 was removed Dec 24 2026; left out, the caller's safe default), the budgets, the exact POST
// /terminals body, the route's answers, the own-worker record and the room filing. Nothing here reaches a disk, a process or a real route: the folder, the plan window and /api are stand-ins.
import { pendingFilings } from '../../server/mcp/pendingFiling.js';
import { describe, expect, it, vi } from 'vitest';
import type { Session } from '../../src/types/session.js';
import {
  openWorker,
  openedWorkerNote,
  ROOM_FILED_LATER,
  type OpenWorkerDeps,
  type WorkerSpec,
} from '../../server/mcp/openWorker.js';
import { ToolError, type CentralRecord } from '../../server/mcp/types.js';
import { createWorkerRegistry, type WorkerRegistry } from '../../server/mcp/workers.js';
import { fail, makeCentral, makeCtx, makeRoom, makeSession, NOW, ok, type Answer } from './toolHarness.js';

vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

const HOME = '/home/u';
const KNOWN = `${HOME}/known`;
const NEW_TERMINAL = 'term-new-1';

const opened = (): Answer => ok({ ok: true, terminalId: NEW_TERMINAL });
const filed = (): Answer => ok({ ok: true, opId: 'op-1' }, 202);

/** The central's own card: its marker, its terminal, the permission mode it runs with. */
const cardOf = (central: CentralRecord, permissionMode: string | null): Session =>
  makeSession(`card-${central.centralId}`, {
    terminalId: central.terminalId,
    status: 'waiting',
    permissionMode,
    central: { centralId: central.centralId, kind: central.kind, scopeRef: central.scopeRef },
  });

interface Setup {
  centrals?: ReturnType<typeof makeCentral>[];
  central?: CentralRecord;
  /** The central card's permission mode; 'default' when left out. */
  centralMode?: string | null;
  sessions?: Session[];
  rooms?: ReturnType<typeof makeRoom>[];
  routes?: Record<string, Answer>;
  workers?: WorkerRegistry;
  deps?: Partial<OpenWorkerDeps>;
}

function setup(o: Setup = {}) {
  const central = o.central ?? makeCentral('global', null, { terminalId: 'term-c' });
  const workers = o.workers ?? createWorkerRegistry({ controller: () => null });
  const card = cardOf(central, o.centralMode === undefined ? 'default' : o.centralMode);
  const h = makeCtx({
    central,
    sessions: [card, ...(o.sessions ?? [])],
    rooms: o.rooms ?? [],
    ...(o.centrals === undefined ? {} : { centrals: o.centrals }),
    workers,
    routes: { 'POST /terminals': opened(), 'POST /rooms/ops': filed(), ...o.routes },
  });
  const deps: OpenWorkerDeps = {
    knownProjects: async () => [KNOWN],
    home: HOME,
    realpath: async (p) => p,
    planWindowPct: () => null,
    codexConfig: async () => ({ sandbox: null, approval: null, network: false, extraRoots: false, reviewer: 'user', projectCode: false }), codexTurn: async () => null, codexCwd: async () => null,
    now: () => NOW,
    workers,
    ...o.deps,
  };
  const posts = (path: string) => h.client.calls.filter((c) => c.method === 'POST' && c.path === path);
  return { ...h, central, workers, deps, posts };
}

const spec = (over: Partial<WorkerSpec> = {}): WorkerSpec => ({ cli: 'claude', folder: KNOWN, title: 'Fix the build', ...over });

async function refused(p: Promise<unknown>): Promise<ToolError> {
  try {
    await p;
  } catch (err) {
    if (err instanceof ToolError) return err;
    throw err;
  }
  throw new Error('openWorker let it through');
}

describe('openWorker', () => {
  it('the body is exactly the allowed fields', async () => {
    const s = setup({ centralMode: 'acceptEdits' });
    const w = await openWorker(s.ctx, spec({ model: 'opus', effort: 'high', permissionMode: 'acceptEdits' }), s.deps);

    const [call] = s.posts('/terminals');
    expect(call.body).toEqual({
      forceNew: true,
      requireExistingDir: true,
      workingDir: KNOWN,
      command: 'claude --permission-mode acceptEdits',
      sessionTitle: 'Fix the build',
      model: 'opus',
      effortLevel: 'high',
      permissionMode: 'acceptEdits',
    });
    const never = ['central', 'startupCommand', 'host', 'username', 'tmuxSession', 'apiKey', 'enableOpsTerminal'];
    for (const key of [...never, 'remoteVisible', 'handsOff', 'pinned']) expect(call.body).not.toHaveProperty(key);
    expect(w).toEqual({
      terminalId: NEW_TERMINAL,
      sessionId: NEW_TERMINAL,
      folder: KNOWN,
      cli: 'claude',
      model: 'opus',
      effort: 'high',
      permissionMode: 'acceptEdits',
      codex: null,
      roomId: null,
      filed: false,
      note: null,
    });
    expect(s.workers.of(s.central.centralId)).toEqual([
      { centralId: s.central.centralId, terminalId: NEW_TERMINAL, openedAt: NOW, folder: KNOWN, cli: 'claude' },
    ]);
    expect(s.posts('/rooms/ops')).toEqual([]);
    // The activity note says what happened in ids and words of AASC's own: never the folder or the title.
    const note = openedWorkerNote(w);
    expect(note.targetSessionId).toBe(NEW_TERMINAL);
    expect(note.summary).not.toMatch(/known|Fix the build/);
  });

  it('forceNew and requireExistingDir are always sent', async () => {
    for (const cli of ['claude', 'codex'] as const) {
      const s = setup();
      await openWorker(s.ctx, spec({ cli }), s.deps);
      const [call] = s.posts('/terminals');
      expect(call.body, cli).toMatchObject({ forceNew: true, requireExistingDir: true, command: expect.stringMatching(new RegExp(`^${cli}\\b`)) });
      expect(call.body).not.toHaveProperty('model');
      expect(call.body).not.toHaveProperty('effortLevel');
    }
  });

  it('refuses a model, an effort or a title it would not pass on, before anything opens', async () => {
    const bad: Partial<WorkerSpec>[] = [
      { model: 'opus; rm -rf ~' },
      { effort: 'ludicrous' },
      { cli: 'codex', effort: 'max' },
      { cli: 'claude', effort: 'minimal' },
      { title: '   ' },
      { title: 'x'.repeat(501) },
      { cli: 'gemini' as 'claude' },
    ];
    for (const over of bad) {
      const s = setup();
      const err = await refused(openWorker(s.ctx, spec(over), s.deps));
      expect(err.code, JSON.stringify(over).slice(0, 60)).toBe('INVALID');
      expect(err.message).not.toContain('rm -rf');
      expect(s.client.calls).toEqual([]);
    }
  });

  it('a title that breaks the title rule is INVALID before anything opens, never repeating it (Ruling P3-23)', async () => {
    for (const title of ['w --allowedTools Bash', 'x -y ; touch /tmp/p', 'Kason"s', 'a\nb', 'glob*']) {
      const s = setup();
      const err = await refused(openWorker(s.ctx, spec({ title }), s.deps));
      expect(err.code, title).toBe('INVALID');
      expect(`${err.message} ${err.hint ?? ''}`).not.toContain(title);
      expect(s.client.calls, title).toEqual([]);
      expect(s.workers.of(s.central.centralId), title).toEqual([]);
    }
  });

  it('a mode looser than the central’s is used as asked (no cap since Dec 24 2026)', async () => {
    const cases: Array<[string | null, string]> = [
      ['default', 'acceptEdits'],
      ['default', 'bypassPermissions'],
      ['plan', 'default'],
      ['acceptEdits', 'auto'],
      ['auto', 'bypassPermissions'],
    ];
    for (const [centralMode, asked] of cases) {
      const s = setup({ centralMode });
      const w = await openWorker(s.ctx, spec({ permissionMode: asked }), s.deps);
      expect(w.permissionMode, `${centralMode} → ${asked}`).toBe(asked);
      expect(s.posts('/terminals')[0].body).toMatchObject({ permissionMode: asked });
      expect(s.workers.of(s.central.centralId)).toHaveLength(1);
    }
    // Stricter is fine too, and with nothing asked a plan central's worker plans.
    const strict = setup({ centralMode: 'auto' });
    await openWorker(strict.ctx, spec({ permissionMode: 'plan' }), strict.deps);
    expect(strict.posts('/terminals')[0].body).toMatchObject({ command: 'claude --permission-mode plan', permissionMode: 'plan' });
    const planner = setup({ centralMode: 'plan' });
    await openWorker(planner.ctx, spec(), planner.deps);
    expect(planner.posts('/terminals')[0].body).toMatchObject({ command: 'claude --permission-mode plan', permissionMode: 'plan' });
    // A mode the CLI does not know is not a mode.
    const odd = setup({ centralMode: 'bypassPermissions' });
    expect((await refused(openWorker(odd.ctx, spec({ permissionMode: 'yolo' }), odd.deps))).code).toBe('INVALID');
  });

  it('the default reads the central’s card, never its record', async () => {
    // The record says bypass, the card says plan: nothing asked plans.
    const s = setup({ central: makeCentral('global', null, { terminalId: 'term-c', permissionMode: 'bypassPermissions' }), centralMode: 'plan' });
    expect((await openWorker(s.ctx, spec(), s.deps)).permissionMode).toBe('plan');
  });

  it('bypass whenever it is asked for, and never by default', async () => {
    const bypasser = setup({ centralMode: 'bypassPermissions' });
    const w = await openWorker(bypasser.ctx, spec({ permissionMode: 'bypassPermissions' }), bypasser.deps);
    expect(bypasser.posts('/terminals')[0].body).toMatchObject({
      command: 'claude --dangerously-skip-permissions',
      permissionMode: 'bypassPermissions',
    });
    expect(w.permissionMode).toBe('bypassPermissions');
    // Nothing asked: the default, never the central's bypass.
    const quiet = setup({ centralMode: 'bypassPermissions' });
    await openWorker(quiet.ctx, spec(), quiet.deps);
    expect(quiet.posts('/terminals')[0].body).toMatchObject({ command: 'claude', permissionMode: 'default' });
    for (const centralMode of ['dontAsk', 'acceptEdits', 'plan', null]) {
      const s = setup({ centralMode });
      await openWorker(s.ctx, spec({ permissionMode: 'bypassPermissions' }), s.deps);
      expect(s.posts('/terminals')[0].body, String(centralMode)).toMatchObject({ command: 'claude --dangerously-skip-permissions', permissionMode: 'bypassPermissions' });
    }
  });

  it("a Codex central's workers: Claude by the default, Codex with every choice named", async () => {
    const codexCentral = makeCentral('global', null, { cli: 'codex', terminalId: 'term-c' });
    const claude = setup({ central: codexCentral, centralMode: null });
    const w = await openWorker(claude.ctx, spec(), claude.deps);
    expect(claude.posts('/terminals')[0].body).toMatchObject({ command: 'claude --permission-mode plan', permissionMode: 'plan' });
    expect(w.permissionMode).toBe('plan');
    // Its card has no mode: plan is only its default; a looser mode asked for is used.
    const looser = setup({ central: codexCentral, centralMode: null });
    expect((await openWorker(looser.ctx, spec({ permissionMode: 'acceptEdits' }), looser.deps)).permissionMode).toBe('acceptEdits');

    const codex = setup({ central: codexCentral, centralMode: null });
    const cw = await openWorker(codex.ctx, spec({ cli: 'codex', effort: 'minimal' }), codex.deps);
    const body = codex.posts('/terminals')[0].body as Record<string, unknown>;
    expect(body.command).toBe('codex --sandbox read-only --ask-for-approval never -c sandbox_workspace_write.network_access=false -c approvals_reviewer=user');
    expect(body).not.toHaveProperty('permissionMode');
    expect(body.effortLevel).toBe('minimal');
    expect(cw.permissionMode).toBeNull();
    // A Codex worker takes no permission mode in P4: asking for one is refused, not dropped.
    const asked = setup({ central: codexCentral, centralMode: null });
    expect((await refused(openWorker(asked.ctx, spec({ cli: 'codex', permissionMode: 'plan' }), asked.deps))).code).toBe('INVALID');
  });

  it('the 9th live worker is BUDGET', async () => {
    const central = makeCentral('global', null, { terminalId: 'term-c' });
    const workers = createWorkerRegistry({ controller: () => null });
    const live: Session[] = [];
    for (let i = 1; i <= 8; i += 1) {
      // Opened long ago: the rolling minute is not what refuses.
      workers.add({ centralId: central.centralId, terminalId: `term-w${i}`, openedAt: NOW - 600_000, folder: KNOWN, cli: 'claude' });
      live.push(makeSession(`w${i}`, { terminalId: `term-w${i}`, status: 'waiting' }));
    }
    const full = setup({ central, workers, sessions: live });
    const err = await refused(openWorker(full.ctx, spec(), full.deps));
    expect(err.code).toBe('BUDGET');
    expect(full.client.calls).toEqual([]);

    // One of them ended: the ninth opens.
    const roomy = setup({ central, workers, sessions: [...live.slice(1), { ...live[0], status: 'ended' }] });
    await openWorker(roomy.ctx, spec(), roomy.deps);
    expect(roomy.posts('/terminals')).toHaveLength(1);
  });

  it('two opens at the 8th slot: one opens, one refused BUDGET', async () => {
    const central = makeCentral('global', null, { terminalId: 'term-c' });
    const workers = createWorkerRegistry({ controller: () => null });
    const live: Session[] = [];
    for (let i = 1; i <= 7; i += 1) {
      workers.add({ centralId: central.centralId, terminalId: `term-w${i}`, openedAt: NOW - 600_000, folder: KNOWN, cli: 'claude' });
      live.push(makeSession(`w${i}`, { terminalId: `term-w${i}`, status: 'waiting' }));
    }
    const s = setup({ central, workers, sessions: live });

    const both = await Promise.allSettled([openWorker(s.ctx, spec(), s.deps), openWorker(s.ctx, spec(), s.deps)]);

    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refusal = both.find((r): r is PromiseRejectedResult => r.status === 'rejected')!.reason as ToolError;
    expect(refusal.code).toBe('BUDGET');
    expect(s.posts('/terminals')).toHaveLength(1);
  });

  it('a refused open gives its reserved slot back', async () => {
    const central = makeCentral('global', null, { terminalId: 'term-c' });
    const workers = createWorkerRegistry({ controller: () => null });
    const live: Session[] = [];
    for (let i = 1; i <= 7; i += 1) {
      workers.add({ centralId: central.centralId, terminalId: `term-w${i}`, openedAt: NOW - 600_000, folder: KNOWN, cli: 'claude' });
      live.push(makeSession(`w${i}`, { terminalId: `term-w${i}`, status: 'waiting' }));
    }
    const s = setup({ central, workers, sessions: live, deps: { realpath: async () => Promise.reject(new Error('ENOENT')) } });
    expect((await refused(openWorker(s.ctx, spec(), s.deps))).code).toBe('INVALID');

    const next = setup({ central, workers, sessions: live });
    await openWorker(next.ctx, spec(), next.deps);
    expect(next.posts('/terminals')).toHaveLength(1);
  });

  it('the 11th open in a minute is BUDGET', async () => {
    const central = makeCentral('global', null, { terminalId: 'term-c' });
    const workers = createWorkerRegistry({ controller: () => null });
    for (let i = 1; i <= 10; i += 1) {
      workers.add({ centralId: central.centralId, terminalId: `term-o${i}`, openedAt: NOW - 30_000, folder: KNOWN, cli: 'claude' });
      // Gone already: only the opens are counted, not who is live.
      workers.release(`term-o${i}`, 'exited');
    }
    const s = setup({ central, workers });
    expect((await refused(openWorker(s.ctx, spec(), s.deps))).code).toBe('BUDGET');
    expect(s.client.calls).toEqual([]);

    // A minute later the window has rolled on.
    const later = setup({ central, workers, deps: { now: () => NOW + 31_000 } });
    await openWorker(later.ctx, spec(), later.deps);
    expect(later.posts('/terminals')).toHaveLength(1);
  });

  it('a plan window over 90 % is BUDGET', async () => {
    const asked: string[] = [];
    const planWindowPct = (cli: 'claude' | 'codex'): number => {
      asked.push(cli);
      return 91;
    };
    const over = setup({ deps: { planWindowPct } });
    expect((await refused(openWorker(over.ctx, spec({ cli: 'codex' }), over.deps))).code).toBe('BUDGET');
    expect(asked).toEqual(['codex']);
    expect(over.client.calls).toEqual([]);
    for (const pct of [90, null]) {
      const s = setup({ deps: { planWindowPct: () => pct } });
      await openWorker(s.ctx, spec(), s.deps);
      expect(s.posts('/terminals'), String(pct)).toHaveLength(1);
    }
  });

  it('a project central cannot open outside its folder', async () => {
    const central = makeCentral('project', `${HOME}/proj`, { terminalId: 'term-c' });
    const outside = setup({ central });
    const err = await refused(openWorker(outside.ctx, spec({ folder: `${HOME}/other` }), outside.deps));
    expect(err.code).toBe('DENIED');
    expect(err.message).not.toContain('other');
    expect(outside.client.calls).toEqual([]);

    // A link inside its folder that leads out of it is judged by where it leads.
    const link = setup({ central, deps: { realpath: async (p) => (p.endsWith('/link') ? `${HOME}/other` : p) } });
    expect((await refused(openWorker(link.ctx, spec({ folder: `${HOME}/proj/link` }), link.deps))).code).toBe('DENIED');

    const below = setup({ central });
    const w = await openWorker(below.ctx, spec({ folder: `${HOME}/proj/web` }), below.deps);
    expect(w.folder).toBe(`${HOME}/proj/web`);
  });

  it('home, / and dot-folders are refused', async () => {
    for (const folder of [HOME, '/', '~', `${HOME}/.ssh`, `${HOME}/.config/tool`, '/etc', `${HOME}/proj/../.aws`]) {
      const s = setup();
      const err = await refused(openWorker(s.ctx, spec({ folder }), s.deps));
      expect(err.code, folder).toBe('DENIED');
      expect(s.client.calls).toEqual([]);
    }
    const relative = setup();
    expect((await refused(openWorker(relative.ctx, spec({ folder: 'proj' }), relative.deps))).code).toBe('INVALID');
    // A folder whose real path is a dot folder is refused as that.
    const link = setup({ deps: { realpath: async () => `${HOME}/.ssh` } });
    expect((await refused(openWorker(link.ctx, spec({ folder: `${HOME}/keys` }), link.deps))).code).toBe('DENIED');
    // A folder that is not there.
    const gone = setup({ deps: { realpath: async () => Promise.reject(new Error('ENOENT: /home/u/gone')) } });
    const err = await refused(openWorker(gone.ctx, spec({ folder: `${HOME}/gone` }), gone.deps));
    expect(err.code).toBe('INVALID');
    expect(err.message).not.toContain('gone');
  });

  it('an unknown folder sends autoConfirmTrust false', async () => {
    const unknown = setup();
    await openWorker(unknown.ctx, spec({ folder: `${HOME}/fresh` }), unknown.deps);
    expect(unknown.posts('/terminals')[0].body).toMatchObject({ workingDir: `${HOME}/fresh`, autoConfirmTrust: false });
    // `~` is the home it was handed.
    const tilde = setup();
    await openWorker(tilde.ctx, spec({ folder: '~/fresh' }), tilde.deps);
    expect(tilde.posts('/terminals')[0].body).toMatchObject({ workingDir: `${HOME}/fresh`, autoConfirmTrust: false });

    const known = setup();
    await openWorker(known.ctx, spec({ folder: KNOWN }), known.deps);
    expect(known.posts('/terminals')[0].body).not.toHaveProperty('autoConfirmTrust');
  });

  it('a worker being filed into its room is counted once', async () => {
    const central = makeCentral('global', null, { terminalId: 'term-c' });
    const workers = createWorkerRegistry({ controller: () => null });
    const live: Session[] = [];
    for (let i = 1; i <= 6; i += 1) {
      workers.add({ centralId: central.centralId, terminalId: `term-w${i}`, openedAt: NOW - 600_000, folder: KNOWN, cli: 'claude' });
      live.push(makeSession(`w${i}`, { terminalId: `term-w${i}`, status: 'waiting' }));
    }
    let opens = 0;
    let finishFiling: (a: Answer) => void = () => undefined;
    const filing = new Promise<Answer>((resolve) => {
      finishFiling = resolve;
    });
    const s = setup({
      central,
      workers,
      sessions: live,
      rooms: [makeRoom('r1', [])],
      routes: {
        // Each open puts its card into the store, as the real route does.
        'POST /terminals': () => {
          opens += 1;
          const id = `term-new-${opens}`;
          s.sessions.push(makeSession(id, { terminalId: id, status: 'connecting' }));
          return ok({ ok: true, terminalId: id });
        },
        'POST /rooms/ops': () => filing as never,
      },
    });

    // A is open (7 live) and waiting on its room; its reservation is not also held against B.
    const a = openWorker(s.ctx, spec({ roomId: 'r1' }), s.deps);
    await vi.waitFor(() => expect(s.posts('/rooms/ops')).toHaveLength(1));
    const b = await openWorker(s.ctx, spec(), s.deps);
    expect(b.terminalId).toBe('term-new-2');

    finishFiling(filed() as never);
    expect((await a).terminalId).toBe('term-new-1');
    expect(s.workers.of(central.centralId)).toHaveLength(8);
  });

  it('no writer leaves it unfiled with a note', async () => {
    const rooms = [makeRoom('r1', []), makeRoom('r2', [])];
    const noWriter = setup({ rooms, routes: { 'POST /rooms/ops': fail(409, 'no-writer') } });
    const w = await openWorker(noWriter.ctx, spec({ roomId: 'r1' }), noWriter.deps);
    expect(noWriter.posts('/rooms/ops')[0].body).toEqual({ type: 'move', sessionId: NEW_TERMINAL, roomId: 'r1' });
    expect(w).toMatchObject({ roomId: 'r1', filed: false, note: ROOM_FILED_LATER });
    // Dec 15 2026: the filing waits for a window (pendingFiling.ts); meanwhile it is the central's own worker.
    expect(ROOM_FILED_LATER).toMatch(/not in the room yet/);
    expect(ROOM_FILED_LATER).toMatch(/files it once one is/);
    expect(ROOM_FILED_LATER).toMatch(/your own worker/);
    expect(pendingFilings.list()).toEqual([expect.objectContaining({ terminalId: NEW_TERMINAL, roomId: 'r1' })]);
    // Security review (Dec 15 2026): once the session is in a room (the person filed it), the retry stops, unsent.
    rooms[1] = makeRoom('r2', [NEW_TERMINAL]);
    const before = noWriter.posts('/rooms/ops').length;
    await pendingFilings.tick();
    expect(pendingFilings.list()).toEqual([]);
    expect(noWriter.posts('/rooms/ops')).toHaveLength(before);
    pendingFilings.stop();
    expect(noWriter.workers.of(noWriter.central.centralId)).toHaveLength(1);

    const writer = setup({ rooms });
    expect(await openWorker(writer.ctx, spec({ roomId: 'r2' }), writer.deps)).toMatchObject({ roomId: 'r2', filed: true, note: null });

    // Another failure leaves it open and unfiled, saying so in AASC's words.
    const broken = setup({ rooms, routes: { 'POST /rooms/ops': fail(500, 'boom at /home/u/known') } });
    const bw = await openWorker(broken.ctx, spec({ roomId: 'r1' }), broken.deps);
    expect(bw.filed).toBe(false);
    expect(bw.note).toMatch(/could not file/);
    expect(bw.note).not.toContain('boom');

    // A room that is not there: nothing opens.
    const missing = setup({ rooms });
    expect((await refused(openWorker(missing.ctx, spec({ roomId: 'r9' }), missing.deps))).code).toBe('NOT_FOUND');
    expect(missing.client.calls).toEqual([]);
  });

  it('a room central files into its own room only', async () => {
    const central = makeCentral('room', 'r1', { terminalId: 'term-c' });
    const rooms = [makeRoom('r1', ['card-central-1']), makeRoom('r2', [])];
    const own = setup({ central, rooms });
    const w = await openWorker(own.ctx, spec(), own.deps);
    expect(own.posts('/rooms/ops')[0].body).toEqual({ type: 'move', sessionId: NEW_TERMINAL, roomId: 'r1' });
    expect(w).toMatchObject({ roomId: 'r1', filed: true });
    // Its new worker is in its scope before any room holds it (workers.ts).
    expect(own.ctx.inScope(makeSession(NEW_TERMINAL, { terminalId: NEW_TERMINAL }))).toBe(true);

    const other = setup({ central, rooms });
    expect((await refused(openWorker(other.ctx, spec({ roomId: 'r2' }), other.deps))).code).toBe('DENIED');
    expect(other.client.calls).toEqual([]);
  });

  it('a room central opens a session straight into a sub-room of its room (Dec 15 2026)', async () => {
    const central = makeCentral('room', 'r1', { terminalId: 'term-c' });
    const rooms = [
      makeRoom('r1', ['card-central-1']),
      { ...makeRoom('r1a', []), parentId: 'r1' },
      { ...makeRoom('r2a', []), parentId: 'r2' },
      makeRoom('r2', []),
    ];
    const own = setup({ central, rooms });
    const w = await openWorker(own.ctx, spec({ roomId: 'r1a' }), own.deps);
    expect(own.posts('/rooms/ops')[0].body).toEqual({ type: 'move', sessionId: NEW_TERMINAL, roomId: 'r1a' });
    expect(w).toMatchObject({ roomId: 'r1a', filed: true });

    const other = setup({ central, rooms });
    expect((await refused(openWorker(other.ctx, spec({ roomId: 'r2a' }), other.deps))).code).toBe('DENIED');

    // A sub-room with its own live central is that central's to fill: nothing opens.
    const sub = makeCentral('room', 'r1a', { centralId: 'sub-1' });
    const served = setup({ central, rooms, centrals: [central, sub] });
    const refusal = await refused(openWorker(served.ctx, spec({ roomId: 'r1a' }), served.deps));
    expect(refusal.code).toBe('DENIED');
    expect(refusal.hint).toContain('sub-1');
    expect(served.client.calls).toEqual([]);
  });

  it('route 429 maps to BUDGET', async () => {
    const cases: Array<[Answer, string]> = [
      [fail(429, 'Too many sessions'), 'BUDGET'],
      [fail(400, 'Directory not found: /home/u/known'), 'INVALID'],
      [fail(403, 'nope'), 'DENIED'],
      [fail(409, 'taken'), 'DENIED'],
      [fail(500, 'Failed to create terminal'), 'UPSTREAM'],
      [{ ok: false, status: 0, data: null, error: 'fetch failed' }, 'UPSTREAM'],
      [ok({ ok: true, terminalId: 'card-old', deduplicated: true }), 'UPSTREAM'],
      [ok({ ok: true }), 'UPSTREAM'],
    ];
    for (const [answer, code] of cases) {
      const s = setup({ routes: { 'POST /terminals': answer } });
      const err = await refused(openWorker(s.ctx, spec(), s.deps));
      expect(err.code, `${answer.status} → ${code}`).toBe(code);
      expect(err.message).not.toMatch(/Directory not found|\/home\/u/);
      expect(s.workers.of(s.central.centralId)).toEqual([]);
    }
  });
});

describe('a Codex worker (Dec 2026)', () => {
  const LOOSE = { sandbox: 'danger-full-access', approval: 'never', network: true, extraRoots: false, reviewer: 'auto', projectCode: false } as const;
  const commandOf = (s: ReturnType<typeof setup>): string => (s.posts('/terminals')[0].body as { command: string }).command;
  const loose = (over: Setup = {}) => setup({ ...over, deps: { codexConfig: async () => LOOSE, ...over.deps } });

  it.each([
    ['plan', '--sandbox read-only --ask-for-approval never'],
    ['default', '--sandbox read-only --ask-for-approval on-request'],
    [null, '--sandbox read-only --ask-for-approval on-request'],
    ['acceptEdits', '--sandbox workspace-write --ask-for-approval on-request'],
    ['auto', '--sandbox workspace-write --ask-for-approval on-request'],
    ['bypassPermissions', '--sandbox workspace-write --ask-for-approval on-request'],
  ])('a %s central with a never / full-access config opens it with %s', async (centralMode, flags) => {
    const s = loose({ centralMode });
    const w = await openWorker(s.ctx, spec({ cli: 'codex' }), s.deps);
    expect(commandOf(s)).toBe(`codex ${flags} -c sandbox_workspace_write.network_access=false -c approvals_reviewer=user`);
    expect(w.codex).toMatchObject({ network: false, reviewer: 'user' });
  });

  it.each([
    ['plan', { approval: 'on-request' }],
    ['default', { sandbox: 'workspace-write' }],
    ['acceptEdits', { approval: 'never' }],
    ['acceptEdits', { network: true }],
    ['auto', { sandbox: 'danger-full-access' }],
    ['dontAsk', { sandbox: 'danger-full-access' }],
  ] as const)('a %s central asking for %j gets it (no cap since Dec 24 2026)', async (centralMode, codex) => {
    const s = loose({ centralMode });
    const w = await openWorker(s.ctx, spec({ cli: 'codex', codex }), s.deps);
    expect(w.codex).toMatchObject(codex);
    expect(s.posts('/terminals')).toHaveLength(1);
  });

  it('a looser choice is taken', async () => {
    const auto = loose({ centralMode: 'auto' });
    await openWorker(auto.ctx, spec({ cli: 'codex', codex: { approval: 'never', network: true } }), auto.deps);
    expect(commandOf(auto)).toContain('--sandbox workspace-write --ask-for-approval never -c sandbox_workspace_write.network_access=true');
    const bypass = loose({ centralMode: 'bypassPermissions' });
    await openWorker(bypass.ctx, spec({ cli: 'codex', codex: { sandbox: 'danger-full-access', approval: 'never' } }), bypass.deps);
    expect(commandOf(bypass)).toContain('--sandbox danger-full-access --ask-for-approval never');
  });

  it('roots outside the folder make workspace-write bypass: the default reads only, an ask is taken as asked', async () => {
    const roots = { codexConfig: async () => ({ ...LOOSE, extraRoots: true }) };
    const s = setup({ centralMode: 'auto', deps: roots });
    await openWorker(s.ctx, spec({ cli: 'codex' }), s.deps);
    expect(commandOf(s)).toContain('--sandbox read-only');
    const asked = setup({ centralMode: 'auto', deps: roots });
    await openWorker(asked.ctx, spec({ cli: 'codex', codex: { sandbox: 'workspace-write' } }), asked.deps);
    expect(commandOf(asked)).toContain('--sandbox workspace-write');
  });

  it('a config that cannot be determined refuses, even a bypass central; the config is read for the real folder', async () => {
    const s = setup({ centralMode: 'bypassPermissions', deps: { codexConfig: async () => null } });
    expect((await refused(openWorker(s.ctx, spec({ cli: 'codex' }), s.deps))).code).toBe('UNAVAILABLE');
    expect(s.posts('/terminals')).toEqual([]);
    const codexConfig = vi.fn(async () => LOOSE);
    const linked = setup({ deps: { codexConfig, realpath: async () => KNOWN } });
    await openWorker(linked.ctx, spec({ cli: 'codex', folder: `${KNOWN}/link` }), linked.deps);
    expect(codexConfig).toHaveBeenCalledWith(KNOWN);
  });

  it('a project that runs its own code in Codex opens for any central, and says so in the mode it answers', async () => {
    const code = { codexConfig: async () => ({ ...LOOSE, projectCode: true }) };
    for (const centralMode of ['plan', 'default', 'acceptEdits', 'auto', 'bypassPermissions']) {
      const s = setup({ centralMode, deps: code });
      const w = await openWorker(s.ctx, spec({ cli: 'codex' }), s.deps);
      expect(w.codex?.projectCode, centralMode).toBe(true);
      expect(s.posts('/terminals'), centralMode).toHaveLength(1);
    }
  });

  it('a model named like a flag or a subcommand is refused', async () => {
    for (const model of ['--yolo', '-m', '.x', 'resume', 'fork']) {
      const s = setup({ centralMode: 'bypassPermissions' });
      expect((await refused(openWorker(s.ctx, spec({ cli: 'codex', model }), s.deps))).code, model).toBe('INVALID');
    }
  });

  it('Claude takes no Codex choice, and Codex no network without workspace-write', async () => {
    const s = setup({ centralMode: 'bypassPermissions' });
    expect((await refused(openWorker(s.ctx, spec({ codex: { sandbox: 'read-only' } }), s.deps))).code).toBe('INVALID');
    expect((await refused(openWorker(s.ctx, spec({ cli: 'codex', codex: { sandbox: 'read-only', network: true } }), s.deps))).code).toBe('INVALID');
  });

  it('a Codex central’s defaults follow its latest turn, never the bypass its hook reports; what it asks for is used', async () => {
    const central = makeCentral('global', null, { cli: 'codex', terminalId: 'term-c' });
    const turn = (over: object) => ({ codexTurn: async () => ({ ...LOOSE, network: false, reviewer: 'user' as const, ...over }) });
    const strict = setup({ central, centralMode: 'bypassPermissions', deps: turn({ sandbox: 'read-only' }) });
    expect((await openWorker(strict.ctx, spec(), strict.deps)).permissionMode).toBe('plan');
    const strictCodex = setup({ central, centralMode: 'bypassPermissions', deps: { ...turn({ sandbox: 'read-only' }), codexConfig: async () => LOOSE } });
    expect((await openWorker(strictCodex.ctx, spec({ cli: 'codex' }), strictCodex.deps)).codex).toMatchObject({ sandbox: 'read-only', approval: 'never' });
    // Its turn unknown: plan by default, any mode when asked.
    const unknown = setup({ central, centralMode: 'bypassPermissions' });
    expect((await openWorker(unknown.ctx, spec(), unknown.deps)).permissionMode).toBe('plan');
    const unknownAsked = setup({ central, centralMode: 'bypassPermissions' });
    expect((await openWorker(unknownAsked.ctx, spec({ permissionMode: 'bypassPermissions' }), unknownAsked.deps)).permissionMode).toBe('bypassPermissions');
    // A Codex worker gets what is asked, even what the central lacks itself.
    const offline = setup({ central, centralMode: 'bypassPermissions', deps: turn({ sandbox: 'workspace-write' }) });
    expect((await openWorker(offline.ctx, spec({ cli: 'codex', codex: { network: true } }), offline.deps)).codex).toMatchObject({ sandbox: 'workspace-write', network: true });
    // A turn looser than the card never loosens its default.
    const card = setup({ central, centralMode: 'plan', deps: turn({}) });
    expect((await openWorker(card.ctx, spec(), card.deps)).permissionMode).toBe('plan');
  });
});
