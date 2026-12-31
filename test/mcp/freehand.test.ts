// test/mcp/freehand.test.ts — "Allow without asking" (Dec 28 2026, server/mcp/freehand.ts): the switch takes the Allow
// card away and gives a plain session the ending, relaunching, renaming and room tools, and changes no rail. Every call
// goes through runTool. /api, the activity log and the ledger's terminal are fakes: nothing reaches a route or a process.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Room } from '../../src/types/room.js';
import type { Session } from '../../src/types/session.js';
import { neverAborted } from '../../server/mcp/callContext.js';
import { createCentralRegistry } from '../../server/mcp/centrals.js';
import { createConfirmBook } from '../../server/mcp/confirm.js';
import { createEventHub } from '../../server/mcp/events.js';
import { FREE_SELF_TOOLS, FREE_TOOLS, mayRunFreely } from '../../server/mcp/freehand.js';
import { centralInstructions } from '../../server/mcp/instructions.js';
import type { OpenWorkerDeps } from '../../server/mcp/openWorker.js';
import type { SessionController } from '../../server/mcp/policy.js';
import { allTools, SELF_TOOLS, toolsFor } from '../../server/mcp/registry.js';
import { runTool } from '../../server/mcp/runTool.js';
import { SELF_ASK_TOOLS } from '../../server/mcp/selfReach.js';
import type { McpDeps } from '../../server/mcp/server.js';
import { config } from '../../server/serverConfig.js';
import { MCP_MAX_PHASE, ToolError, WAITS_FOR_PERSON, type CentralKind } from '../../server/mcp/types.js';
import { createWorkerRegistry } from '../../server/mcp/workers.js';
import { fakeBus, globalInput } from './centralFixtures.js';
import { testDeliver } from './deliverFixtures.js';
import { envelope, fakeClient, makeSession, NOW, ok, type ApiCall } from './toolHarness.js';

vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));
vi.mock('../../server/centralBook.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../server/centralBook.js')>()),
  keepCentral: vi.fn(),
}));
const seam = vi.hoisted(() => ({ open: null as unknown }));
vi.mock('../../server/mcp/workerDeps.js', () => ({
  openWorkerDepsFor: () => seam.open,
  routeDepsFor: () => ({}),
  knownRootsOf: async () => [],
  planWindowPct: () => null,
}));

const HOME = '/home/u';
const PROJ = `${HOME}/code/app`;
const OTHER = `${HOME}/code/other`;
const card = (id: string, folder: string, over: Partial<Session> = {}): Session =>
  makeSession(id, {
    terminalId: `term-${id}`, status: 'waiting', projectPath: folder, title: `Title ${id}`,
    sshConfig: { host: 'localhost', workingDir: folder } as unknown as Session['sshConfig'], ...over,
  });

interface Options {
  on?: boolean;
  sessions?: Session[];
  controller?: (sessionId: string) => SessionController | null;
  rooms?: Room[];
}

/** A plain session `me000001`, a global central `boss0001` and other sessions; no AASC window is open. */
function world(o: Options = {}) {
  const registry = createCentralRegistry();
  const seat = registry.mint({ kind: 'self', scopeRef: 'term-me000001', cli: 'claude', permissionMode: null });
  registry.attachTerminal(seat.centralId, 'term-me000001');
  const boss = registry.mint(globalInput());
  registry.attachTerminal(boss.centralId, 'term-boss0001');
  const sessions: Session[] = [
    card('near0001', PROJ),
    card('me000001', PROJ),
    card('far00001', OTHER),
    card('boss0001', PROJ, { central: { centralId: boss.centralId, kind: 'global', scopeRef: null } }),
    ...(o.sessions ?? []),
  ];
  const rooms: Room[] = o.rooms ?? [{ id: 'room-1', name: 'Work', sessionIds: ['far00001'] } as Room];
  const state = { on: o.on ?? true };
  const workers = createWorkerRegistry({ controller: () => null });
  const t = testDeliver({ sessions: () => sessions, ...(o.controller ? { controller: o.controller } : {}) });
  for (const s of sessions) t.ledgerDeps.setSession(s);
  const client = fakeClient({
    // Nobody is at the Mac: a call that needed a card would be NO_WINDOW.
    'GET /presence': ok({ ok: true, data: { devices: [], workspaceWriter: null } }),
    ...Object.fromEntries(sessions.flatMap((s) => [
      [`POST /sessions/${s.sessionId}/prompt`, ok({ ok: true }, 202)],
      [`POST /sessions/${s.sessionId}/kill`, ok({ ok: true, killedPid: 4_242, terminalId: s.terminalId })],
      [`DELETE /sessions/${s.sessionId}`, ok({ ok: true, removed: true })],
      [`PUT /sessions/${s.sessionId}/title`, ok({ ok: true })],
      [`GET /sessions/${s.sessionId}/queue`, ok({ items: [], updatedAt: 1, automation: null })],
      [`GET /db/sessions/${s.sessionId}/notes`, envelope([{ id: 7, text: 'old note', updated_at: 1 }])],
    ])),
    'GET /db/sessions/gone0001': envelope({ session: { title: 'Old', summary: '', project_path: OTHER, last_activity_at: 1, total_prompts: 2 }, notes: [] }),
    'DELETE /db/sessions/gone0001': envelope({}),
    'DELETE /db/notes/7': envelope({}),
    'POST /rooms/ops': ok({ ok: true }, 202),
    'POST /terminals': (call: ApiCall) => {
      const fresh = card('new00001', (call.body as { workingDir: string }).workingDir, { status: 'connecting' });
      sessions.push(fresh);
      t.ledgerDeps.setSession(fresh);
      return ok({ ok: true, terminalId: 'term-new00001' });
    },
    'GET /db/sessions': ok({ sessions: [], total: 0, page: 1, pageSize: 1 }),
  });
  const book = createConfirmBook();
  const deps: McpDeps = {
    registry, client: () => client, sessions: () => sessions, rooms: () => rooms,
    events: createEventHub(fakeBus().subscribe), now: () => NOW, deliver: t.deliver, confirms: book, workers,
    grants: { has: () => false, add: () => true, remove: () => false, list: () => [] },
    // What the setting answers (runtime.ts): every session while the switch is on, else the project.
    selfReach: () => (state.on ? 'all' : 'project'), freehand: () => state.on, home: HOME,
  };
  seam.open = {
    knownProjects: async () => [PROJ, OTHER], home: HOME, realpath: async (p: string) => p, planWindowPct: () => null,
    codexConfig: async () => ({ sandbox: null, approval: null, network: false, extraRoots: false, reviewer: 'user', projectCode: false }),
    codexTurn: async () => null, codexCwd: async () => null, now: () => NOW, workers,
  } satisfies OpenWorkerDeps;
  const callAs = (centralId: string) => (name: string, args: Record<string, unknown>) => {
    const p = runTool(allTools().find((x) => x.name === name)!, args, { centralId, deps, signal: neverAborted, via: 'call' });
    p.catch(() => undefined);
    return p;
  };
  const writes = () => client.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
  return { call: callAs(seat.centralId), asBoss: callAs(boss.centralId), book, client, writes, deps, sessions, state, t, workers };
}

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try { await p; } catch (err) { if (err instanceof ToolError) return err.code; throw err; }
  return 'ran';
};
const everyTool = allTools();
const byName = (name: string) => everyTool.find((t) => t.name === name);

describe('the lists', () => {
  it('name real tools, and never one that leaves the Mac, shares a session or uninstalls', () => {
    for (const name of [...FREE_TOOLS, ...FREE_SELF_TOOLS]) expect(byName(name), name).toBeDefined();
    const asks = everyTool.filter((t) => WAITS_FOR_PERSON.has(t.risk) && !mayRunFreely(t)).map((t) => t.name);
    expect(asks.filter((n) => !n.startsWith('cloud_')).sort()).toEqual(['computer_session_end', 'computer_session_start', 'memory_retire', 'resource_uninstall', 'session_set_shared']);
    for (const t of everyTool.filter((x) => x.toolset === 'cloud' || x.risk === 'outward')) expect(mayRunFreely(t), t.name).toBe(false);
    // Not even one put on the list by mistake.
    expect(mayRunFreely({ name: 'session_kill', risk: 'outward', toolset: 'sessions' })).toBe(false);
  });

  it('cover each tool of theirs that would ask: a plain session is never given one that still asks', () => {
    for (const name of FREE_SELF_TOOLS) {
      const tool = byName(name)!;
      if (WAITS_FOR_PERSON.has(tool.risk)) expect(mayRunFreely(tool), name).toBe(true);
    }
    for (const name of SELF_ASK_TOOLS) expect(FREE_TOOLS.has(name), name).toBe(true);
  });

  it('are given to a plain session only while the switch is on; no central gains or loses a tool', () => {
    const reg = createCentralRegistry();
    const self = reg.mint({ kind: 'self', scopeRef: 't', cli: 'claude', permissionMode: null });
    const names = (free: boolean) => new Set(toolsFor(self, MCP_MAX_PHASE, everyTool, free).map((t) => t.name));
    expect(names(false)).toEqual(SELF_TOOLS);
    expect(names(true)).toEqual(new Set([...SELF_TOOLS, ...FREE_SELF_TOOLS]));
    expect(names(true).has('central_create')).toBe(false);
    const boss = reg.mint(globalInput());
    expect(toolsFor(boss, MCP_MAX_PHASE, everyTool, true)).toEqual(toolsFor(boss, MCP_MAX_PHASE, everyTool, false));
  });

  it.each<CentralKind>(['global', 'room', 'project', 'agenda', 'self'])('says so in the %s playbook, within its size', (kind) => {
    const text = centralInstructions(kind, MCP_MAX_PHASE, true);
    if (kind !== 'self') expect(text.length).toBeLessThan(1_500);
    expect(text).not.toBe(centralInstructions(kind, MCP_MAX_PHASE));
    expect(text).toMatch(/at once/);
  });
});

describe('a plain session with the switch on, and no window open', () => {
  let w: ReturnType<typeof world>;
  beforeEach(() => { w = world(); });

  it('prompts, hands work to and opens sessions anywhere with no card', async () => {
    await w.call('prompt_send', { to: 'far00001', text: 'go' });
    expect(w.writes()).toEqual(['POST /sessions/far00001/prompt']);
    await w.call('session_create', { agent: 'claude', folder: OTHER });
    expect(w.writes()).toContain('POST /terminals');
    await expect(w.call('task_delegate', { to: 'near0001', task: 'check it' })).resolves.toBeTruthy();
    expect(w.book.pending()).toEqual([]);
  });

  it('kills, closes and renames another session, and logs each', async () => {
    await w.call('session_kill', { id: 'far00001' });
    await w.call('session_close', { id: 'near0001' });
    await w.call('session_set_title', { id: 'near0001', title: 'New name' });
    expect(w.writes()).toEqual(['POST /sessions/far00001/kill', 'DELETE /sessions/near0001', 'PUT /sessions/near0001/title']);
    const rows = w.t.deliver.activity.listActivity({}).map((r) => r.summary).join('\n');
    expect(rows).toMatch(/ran without asking .*kill session/);
    expect(rows).toMatch(/killed a session/);
  });

  it('deletes a note and a past session, and changes any room', async () => {
    await w.call('note_delete', { sessionId: 'far00001', noteId: 7 });
    await w.call('history_delete', { id: 'gone0001' });
    await w.call('room_rename', { roomId: 'room-1', name: 'Done' });
    expect(w.writes()).toEqual(['DELETE /db/notes/7', 'DELETE /db/sessions/gone0001', 'POST /rooms/ops']);
  });

  it('never ends itself or a central, and hands itself nothing', async () => {
    for (const name of ['session_kill', 'session_close', 'session_restart', 'session_interrupt']) {
      expect(await codeOf(w.call(name, { id: 'me000001' })), name).toBe('INVALID');
      expect(await codeOf(w.call(name, { id: 'boss0001' })), name).toBe('INVALID');
    }
    expect(await codeOf(w.call('prompt_send', { to: 'me000001', text: 'go' }))).toBe('INVALID');
    expect(await codeOf(w.call('prompt_send', { to: 'boss0001', text: 'go' }))).toBe('INVALID');
    expect(await codeOf(w.call('task_delegate', { to: 'auto', task: 'go' }))).toBe('INVALID');
    expect(w.writes()).toEqual([]);
  });

  // Security review, Dec 28 2026.
  it('never switches its own queue on, nor types a model into itself', async () => {
    expect(await codeOf(w.call('queue_ask_enable', { id: 'me000001', itemId: 1 }))).toBe('INVALID');
    expect(await codeOf(w.call('session_set_model', { id: 'me000001', model: 'opus' }))).toBe('INVALID');
    expect(w.writes()).toEqual([]);
  });

  it('is named in the log as the one who acted, and its answer claims no allow from the person', async () => {
    const out = await w.call('session_kill', { id: 'far00001' });
    expect(out.data).not.toHaveProperty('allowedByPerson');
    const rows = w.t.deliver.activity.listActivity({});
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) expect(row.centralSessionId).toBe('me000001');
  });

  it('counts the sessions plain sessions opened against the total, so they cannot multiply', async () => {
    const before = config.mcp;
    config.mcp = { ...before, maxLiveWorkersTotal: 2 };
    const other = w.deps.registry.mint({ kind: 'self', scopeRef: 'term-near0001', cli: 'claude', permissionMode: null });
    for (const id of ['far00001', 'near0001']) w.workers.add({ centralId: other.centralId, terminalId: `term-${id}`, openedAt: NOW, folder: OTHER, cli: 'claude' });
    const code = await codeOf(w.call('session_create', { agent: 'claude', folder: OTHER }));
    config.mcp = before;
    expect(code).toBe('BUDGET');
  });

  it('leaves a session alone while a global central is driving it', async () => {
    await w.asBoss('prompt_send', { to: 'far00001', text: 'work' });
    const before = w.writes();
    expect(await codeOf(w.call('session_kill', { id: 'far00001' }))).not.toBe('ran');
    expect(w.writes()).toEqual(before);
  });

  it('still asks for a cloud sync', async () => {
    expect(await codeOf(w.call('cloud_sync_now', {}))).not.toBe('ran');
    expect(w.writes()).toEqual([]);
  });

  it('files its own agenda default by its terminal, not the first session it sees', async () => {
    const { ownSessionId } = await import('../../server/mcp/tools/agendaReach.js');
    const { contextFor } = await import('../../server/mcp/callContext.js');
    const seat = w.deps.registry.byTerminal('term-me000001')!;
    const ctx = contextFor(seat.centralId, w.deps, neverAborted, undefined, undefined, undefined, 'agenda_add');
    expect(ctx.scopedSessions()).toHaveLength(4);
    expect(ownSessionId(ctx)).toBe('me000001');
  });
});

it('keeps every rail: hands-off, a person typing, a session busy with a task', async () => {
  const w = world({
    sessions: [card('hand0001', PROJ, { handsOff: true }), card('type0001', PROJ)],
    controller: (id) => (id === 'type0001' ? { clientId: 'mac-1', lastActivityAt: NOW - 1_000, lastInputAt: NOW - 1_000 } : null),
  });
  await w.asBoss('task_delegate', { to: 'far00001', task: 'long job' });
  const before = w.writes();
  for (const name of ['session_kill', 'session_close']) {
    expect(await codeOf(w.call(name, { id: 'hand0001' }))).toBe('HANDS_OFF');
    expect(await codeOf(w.call(name, { id: 'type0001' }))).toBe('HUMAN_ACTIVE');
    expect(await codeOf(w.call(name, { id: 'far00001' }))).toBe('BUSY');
  }
  expect(await codeOf(w.call('session_set_title', { id: 'hand0001', title: 'x' }))).toBe('HANDS_OFF');
  expect(await codeOf(w.call('prompt_send', { to: 'hand0001', text: 'go' }))).toBe('HANDS_OFF');
  expect(w.writes()).toEqual(before);
});

it('applies to a central too: a kill runs with nobody at the Mac', async () => {
  const w = world();
  await w.asBoss('session_kill', { id: 'far00001' });
  expect(w.writes()).toEqual(['POST /sessions/far00001/kill']);
  const off = world({ on: false });
  expect(await codeOf(off.asBoss('session_kill', { id: 'far00001' }))).toBe('NO_WINDOW');
  expect(off.writes()).toEqual([]);
});

it('stops at once when it is turned off, for the tools a running session already has', async () => {
  const w = world();
  await w.call('session_kill', { id: 'far00001' });
  w.state.on = false;
  const before = w.writes();
  for (const [name, args] of [
    ['session_kill', { id: 'near0001' }], ['session_close', { id: 'near0001' }], ['session_resume', { id: 'near0001' }],
    ['session_fork', { id: 'near0001' }], ['room_delete', { roomId: 'room-1' }], ['history_list', {}], ['note_delete', { sessionId: 'near0001', noteId: 7 }],
  ] as const) expect(await codeOf(w.call(name, args)), name).toBe('DENIED');
  expect(await codeOf(w.call('session_set_title', { id: 'near0001', title: 'x' }))).toBe('NOT_IN_SCOPE');
  expect(await codeOf(w.call('prompt_send', { to: 'near0001', text: 'go' }))).toBe('NO_WINDOW');
  expect(w.writes()).toEqual(before);
});
