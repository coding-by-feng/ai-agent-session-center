// test/mcp/noPermissionCap.test.ts — the permission-mode cap is gone (Dec 24 2026, the person's call: "AASC is free").
// A central opens, resumes, reconnects, forks, clones and relaunches a session in any permission mode, looser than its
// own included, Codex too. What stays: a session opened with no mode still gets the safe default (default, or plan for
// a plan caller; Codex: codexDefaultFor the caller's mode, read-only when the config would let workspace-write out of
// the folder), an unknown mode name is INVALID, and a Codex config AASC cannot read is UNAVAILABLE.
// Nothing here reaches a disk, a process or a real route: every dependency is a stand-in.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../src/types/session.js';
import { openWorker, type OpenWorkerDeps, type WorkerSpec } from '../../server/mcp/openWorker.js';
import { allTools } from '../../server/mcp/registry.js';
import type { CentralRecord } from '../../server/mcp/types.js';
import { createWorkerRegistry, type WorkerRegistry } from '../../server/mcp/workers.js';
import { makeCentral, makeCtx, makeSession, NOW, ok, run, type Answer } from './toolHarness.js';

vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));
const seam = vi.hoisted(() => ({ open: null as unknown, history: {} as Record<string, unknown> }));
vi.mock('../../server/mcp/workerDeps.js', () => ({
  openWorkerDepsFor: () => seam.open,
  routeDepsFor: () => ({}),
  knownRootsOf: async () => [],
  planWindowPct: () => null,
}));
vi.mock('../../server/mcp/historyDeps.js', () => ({ historyDeps: () => seam.history }));

const HOME = '/home/u';
const PROJ = `${HOME}/code/app`;
const ID = 's-free-1111';
const HISTORY_ID = '01a22e0d-b68d-7f92-8779-89dc3935fb91';
const PLAIN = { sandbox: null, approval: null, network: false, extraRoots: false, reviewer: 'user', projectCode: false } as const;
const READ_ONLY_TURN = { sandbox: 'read-only', approval: 'never', network: false, extraRoots: false, reviewer: 'user' } as const;
const CODEX_FULL = { sandbox: 'danger-full-access', approval: 'never', network: false, extraRoots: false, reviewer: 'user' } as const;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const cardOf = (c: CentralRecord, mode: string | null): Session =>
  makeSession(`card-${c.centralId}`, {
    terminalId: c.terminalId,
    status: 'waiting',
    permissionMode: mode,
    central: { centralId: c.centralId, kind: c.kind, scopeRef: c.scopeRef },
  });

interface World {
  central?: CentralRecord;
  centralMode?: string | null;
  card?: Session;
  routes?: Record<string, Answer>;
  deps?: Partial<OpenWorkerDeps>;
}

let opened = 0;
const opens = (): Answer => () => {
  opened += 1;
  return ok({ ok: true, terminalId: `term-new-${opened}`, newTerminal: true });
};

function world(o: World = {}) {
  const central = o.central ?? makeCentral('global', null, { terminalId: 'term-c' });
  const workers: WorkerRegistry = createWorkerRegistry({ controller: () => null });
  const extra = o.card === undefined ? [] : [o.card];
  const routes: Record<string, Answer> = {
    'POST /terminals': opens(),
    [`POST /sessions/${ID}/resume`]: opens(),
    [`POST /sessions/${ID}/reconnect-terminal`]: opens(),
    [`POST /sessions/${ID}/fork`]: opens(),
    [`POST /sessions/${ID}/clone`]: opens(),
    [`POST /sessions/${HISTORY_ID}/resume`]: opens(),
    'POST /rooms/ops': ok({ ok: true, opId: 'op-1' }, 202),
    ...o.routes,
  };
  const h = makeCtx({ central, sessions: [cardOf(central, o.centralMode === undefined ? 'default' : o.centralMode), ...extra], workers, routes, allowedByPerson: () => true });
  const deps: OpenWorkerDeps = {
    knownProjects: async () => [PROJ],
    home: HOME,
    realpath: async (p) => p,
    planWindowPct: () => null,
    codexConfig: async () => PLAIN,
    codexTurn: async () => null,
    codexCwd: async () => null,
    now: () => NOW,
    workers,
    ...o.deps,
  };
  seam.open = deps;
  const posts = () => h.client.calls.filter((c) => c.method === 'POST');
  return { ...h, central, deps, posts };
}

const spec = (over: Partial<WorkerSpec> = {}): WorkerSpec => ({ cli: 'claude', folder: PROJ, title: 'Free work', ...over });
const codexCentral = (): CentralRecord => makeCentral('global', null, { cli: 'codex', terminalId: 'term-c' });

describe('session_create: any mode, looser than the caller included', () => {
  it.each(['plan', 'default', 'acceptEdits', 'auto', 'dontAsk', null])('a %s central opens a bypassPermissions Claude session', async (centralMode) => {
    const w = world({ centralMode });
    const out = await run('session_create', { agent: 'claude', folder: PROJ, permissionMode: 'bypassPermissions' }, w.ctx);
    expect(w.posts().find((c) => c.path === '/terminals')?.body).toMatchObject({
      command: 'claude --dangerously-skip-permissions',
      permissionMode: 'bypassPermissions',
    });
    expect(out.data).toMatchObject({ permissionMode: 'bypassPermissions' });
  });

  it('a Codex central whose own turn is read-only opens a bypassPermissions Claude session and a full-access Codex one', async () => {
    const claude = world({ central: codexCentral(), centralMode: null, deps: { codexTurn: async () => READ_ONLY_TURN } });
    await run('session_create', { agent: 'claude', folder: PROJ, permissionMode: 'bypassPermissions' }, claude.ctx);
    expect(claude.posts()[0].body).toMatchObject({ command: 'claude --dangerously-skip-permissions' });

    const codex = world({ central: codexCentral(), centralMode: null, deps: { codexTurn: async () => READ_ONLY_TURN } });
    await run('session_create', { agent: 'codex', folder: PROJ, sandbox: 'danger-full-access', approval: 'never' }, codex.ctx);
    expect((codex.posts()[0].body as { command: string }).command).toContain('--sandbox danger-full-access --ask-for-approval never');
  });

  it('a plan central opens a workspace-write Codex session with network on', async () => {
    const w = world({ centralMode: 'plan' });
    await openWorker(w.ctx, spec({ cli: 'codex', codex: { sandbox: 'workspace-write', approval: 'never', network: true } }), w.deps);
    expect((w.posts()[0].body as { command: string }).command).toContain('--sandbox workspace-write --ask-for-approval never -c sandbox_workspace_write.network_access=true');
  });

  it('roots outside the folder no longer stop an explicit workspace-write ask', async () => {
    const w = world({ centralMode: 'auto', deps: { codexConfig: async () => ({ ...PLAIN, extraRoots: true }) } });
    await openWorker(w.ctx, spec({ cli: 'codex', codex: { sandbox: 'workspace-write' } }), w.deps);
    expect((w.posts()[0].body as { command: string }).command).toContain('--sandbox workspace-write');
  });
});

describe('the defaults are unchanged', () => {
  it('nothing asked: default, or plan for a plan caller; never the caller’s looser mode', async () => {
    for (const [centralMode, want] of [['bypassPermissions', 'default'], ['auto', 'default'], ['default', 'default'], ['plan', 'plan']] as const) {
      const w = world({ centralMode });
      const out = await openWorker(w.ctx, spec(), w.deps);
      expect(out.permissionMode, centralMode).toBe(want);
    }
    // A Codex central whose turn is unknown counts as plan for its default.
    const codex = world({ central: codexCentral(), centralMode: null });
    expect((await openWorker(codex.ctx, spec(), codex.deps)).permissionMode).toBe('plan');
  });

  it('a Codex worker with no choice gets codexDefaultFor the caller, and reads only when workspace-write would leave the folder', async () => {
    const plan = world({ centralMode: 'plan' });
    expect((await openWorker(plan.ctx, spec({ cli: 'codex' }), plan.deps)).codex).toMatchObject({ sandbox: 'read-only', approval: 'never' });
    const auto = world({ centralMode: 'auto' });
    expect((await openWorker(auto.ctx, spec({ cli: 'codex' }), auto.deps)).codex).toMatchObject({ sandbox: 'workspace-write', approval: 'on-request' });
    const roots = world({ centralMode: 'auto', deps: { codexConfig: async () => ({ ...PLAIN, extraRoots: true }) } });
    expect((await openWorker(roots.ctx, spec({ cli: 'codex' }), roots.deps)).codex).toMatchObject({ sandbox: 'read-only' });
  });

  it('an unknown mode name is still INVALID, and an unreadable Codex config still UNAVAILABLE', async () => {
    const w = world({ centralMode: 'bypassPermissions' });
    await expect(openWorker(w.ctx, spec({ permissionMode: 'yolo' }), w.deps)).rejects.toMatchObject({ code: 'INVALID' });
    const c = world({ deps: { codexConfig: async () => null } });
    await expect(openWorker(c.ctx, spec({ cli: 'codex', codex: { sandbox: 'danger-full-access' } }), c.deps)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(w.posts()).toEqual([]);
    expect(c.posts()).toEqual([]);
  });
});

describe('relaunches keep the card’s own mode', () => {
  const endedCard = (over: Partial<Session> = {}): Session =>
    makeSession(ID, { status: 'ended', cliSource: 'claude', projectPath: PROJ, startupCommand: 'claude --model sonnet', terminalId: null, ...over });

  it.each(['session_resume', 'session_reconnect', 'session_fork', 'session_clone'])('%s of a bypass card from an auto central goes through', async (tool) => {
    const w = world({ centralMode: 'auto', card: endedCard({ permissionMode: 'bypassPermissions', startupCommand: 'claude --dangerously-skip-permissions' }) });
    await run(tool, { id: ID }, w.ctx);
    expect(w.posts()).toHaveLength(1);
  });

  it('a Codex card started full-access is resumed by a plan central with its own mode pinned', async () => {
    const card = endedCard({ cliSource: 'codex', permissionMode: null, startupCommand: 'codex --dangerously-bypass-approvals-and-sandbox' });
    const w = world({ centralMode: 'plan', card, deps: { codexCwd: async () => PROJ } });
    await run('session_resume', { id: ID }, w.ctx);
    expect(w.posts()[0].body).toMatchObject({ codex: { sandbox: 'danger-full-access', approval: 'never' } });
  });
});

describe('a history resume keeps the mode it ran in', () => {
  const row = { id: HISTORY_ID, title: 'Old work', project_path: PROJ, source: 'ssh' };
  const history = (plan: object) => ({
    row: async () => row,
    plan: async () => plan,
    launch: () => ({ kind: 'session', handsOff: false, permissionMode: null }),
    wasCentral: async () => false,
    running: async () => false,
  });
  const tool = () => allTools().find((t) => t.name === 'session_resume')!;

  it('Claude: a bypass session resumed by an auto central opens in bypass, and the card says nothing of tightening', async () => {
    const w = world({ centralMode: 'auto' });
    seam.history = history({ cli: 'claude', command: 'claude', workingDir: PROJ, permissionMode: 'bypassPermissions', fileId: '1:2:3', codexMode: null });
    const card = await tool().confirm!({ id: HISTORY_ID } as never, w.ctx);
    expect(card?.detail).not.toMatch(/tighten/i);
    const out = (await tool().run({ id: HISTORY_ID } as never, w.ctx)) as { data: Record<string, unknown> };
    expect(w.posts()[0].body).toMatchObject({ history: { permissionMode: 'bypassPermissions' } });
    expect(out.data).toMatchObject({ permissionMode: 'bypassPermissions' });
    expect(out.data).not.toHaveProperty('tightened');
  });

  it('Codex: a full-access conversation resumed by a plan central keeps its own sandbox and approval', async () => {
    const w = world({ centralMode: 'plan', deps: { codexCwd: async () => PROJ } });
    seam.history = history({ cli: 'codex', command: 'codex', workingDir: PROJ, lastDir: PROJ, fileId: '1:2:3', codexMode: CODEX_FULL });
    await tool().confirm!({ id: HISTORY_ID } as never, w.ctx);
    await tool().run({ id: HISTORY_ID } as never, w.ctx);
    expect(w.posts()[0].body).toMatchObject({ history: { cli: 'codex', codex: { sandbox: 'danger-full-access', approval: 'never' } } });
  });
});

describe('guard: the cap’s refusal never comes back', () => {
  const filesUnder = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? filesUnder(path) : /\.(ts|js|mjs|sh|md)$/.test(name) ? [path] : [];
    });

  it('no file in server/ says a central opens nothing looser than its own permission mode', () => {
    const root = join(import.meta.dirname, '..', '..', 'server');
    const hits = filesUnder(root).filter((f) => /no looser than (?:its|your) own permission mode/i.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });

  it('no MCP tool description tells a central to stay within its own mode', () => {
    for (const t of allTools()) {
      expect(t.description, t.name).not.toMatch(/never looser|no looser|tightened to your/i);
    }
  });
});
