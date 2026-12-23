// test/mcp/tools.centralCreate.test.ts — Dec 23 2026: a central starts a central below it (`central_create`), and sends
// a prompt into one below it (`prompt_send` through the hand-off rails), and a chain of hand-offs stops at three.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Room } from '../../src/types/room.js';
import type { Session } from '../../src/types/session.js';
import { clearPromptHopsForTest, handOffDepth, MAX_CHAIN_CENTRALS, notePromptHop, PROMPT_HOP_TTL_MS, recentPromptHops } from '../../server/mcp/handOffChain.js';
import { PHONE_ANSWERABLE } from '../../server/mcp/phoneAnswerable.js';
import { assertMayHandOff, SteerRefusal, type SteerContext } from '../../server/mcp/policy.js';
import { allTools, SELF_TOOLS, toolsFor } from '../../server/mcp/registry.js';
import { setCentralCreateDepsForTest, type CentralLaunchSpec } from '../../server/mcp/tools/centralCreate.js';
import { ALL_TOOLSETS, type CentralRecord } from '../../server/mcp/types.js';
import { makeCentral, makeCtx, makeRoom, makeSession, NOW, ok, run, runRefused } from './toolHarness.js';

vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

const HOME = '/Users/test';
const FOLDER = `${HOME}/code/payments`;

const sub = (id: string, parentId: string, name: string): Room => ({ ...makeRoom(id, [], name), parentId });
const ROOMS: Room[] = [makeRoom('p', [], 'Payments'), sub('c', 'p', 'API'), sub('g', 'c', 'Auth'), makeRoom('x', [], 'Ops')];

const global = makeCentral('global', null, { centralId: 'central-g', terminalId: 'term-g' });
const roomP = makeCentral('room', 'p', { centralId: 'central-p', terminalId: 'term-p' });
const roomC = makeCentral('room', 'c', { centralId: 'central-c', terminalId: 'term-c' });
const roomX = makeCentral('room', 'x', { centralId: 'central-x', terminalId: 'term-x' });
const otherGlobal = makeCentral('global', null, { centralId: 'central-g2', terminalId: 'term-g2' });
const project = makeCentral('project', FOLDER, { centralId: 'central-j', terminalId: 'term-j' });

const cardOf = (c: CentralRecord): Session =>
  makeSession(`card-${c.centralId}`, { terminalId: c.terminalId, status: 'waiting', central: { centralId: c.centralId, kind: c.kind, scopeRef: c.scopeRef } });

let launched: CentralLaunchSpec[];
let filed: Array<{ terminalId: string; roomId: string }>;
let known: string[];
let planPct: number | null;
const LINK = `${HOME}/links/payments`;

beforeEach(() => {
  launched = [];
  filed = [];
  known = [];
  planPct = null;
  clearPromptHopsForTest();
  setCentralCreateDepsForTest(() => ({
    workers: {
      knownProjects: async () => known,
      home: HOME,
      realpath: async (p) => (p === LINK ? FOLDER : p),
      planWindowPct: () => planPct,
      now: () => NOW,
      codexConfig: async () => null,
      codexTurn: async () => null,
      codexCwd: async () => null,
    },
    launch: async (spec) => {
      launched.push(spec);
      return { centralId: 'central-new', sessionId: 'card-new', terminalId: 'term-new' };
    },
    file: async (_ctx, terminalId, roomId) => {
      filed.push({ terminalId, roomId });
      return { filed: true, note: null };
    },
  }));
});

afterEach(() => setCentralCreateDepsForTest(null));

const ctxFor = (central: CentralRecord, centrals: CentralRecord[] = [central]) =>
  makeCtx({ central, rooms: ROOMS, centrals, sessions: centrals.map(cardOf) }).ctx;

const confirmOf = async (central: CentralRecord, args: Record<string, unknown>, centrals?: CentralRecord[]) => {
  const tool = allTools().find((t) => t.name === 'central_create');
  return tool?.confirm?.(args, ctxFor(central, centrals));
};

describe('central_create: the tool', () => {
  const tool = () => allTools().find((t) => t.name === 'central_create');

  it('asks the person every time, on the Mac only, and is not a plain session’s', () => {
    expect(tool()?.risk).toBe('ask');
    expect(tool()?.askEveryTime).toBe(true);
    expect(PHONE_ANSWERABLE.has('central_create')).toBe(false);
    expect(SELF_TOOLS.has('central_create')).toBe(false);
  });

  it('is listed for a global or a room central, never a project central or a plain session', () => {
    const listed = (kind: CentralRecord['kind']) => toolsFor({ toolsets: [...ALL_TOOLSETS], kind }, 6).some((t) => t.name === 'central_create');
    expect(listed('global')).toBe(true);
    expect(listed('room')).toBe(true);
    expect(listed('project')).toBe(false);
    expect(listed('self')).toBe(false);
    expect(listed('agenda')).toBe(false);
  });
});

describe('central_create: who opens which', () => {
  it('a global central starts a room central for a room it names, no looser than itself', async () => {
    const ask = await confirmOf(global, { kind: 'room', room: 'Payments', folder: FOLDER });
    expect(ask?.summary).toBe('start a room central for “Payments” (claude, default)');
    expect(ask?.targetSessionId).toBeNull();

    const result = await run('central_create', { kind: 'room', room: 'Payments', folder: FOLDER }, ctxFor(global));
    expect(launched).toHaveLength(1);
    expect(launched[0]).toMatchObject({ kind: 'room', scopeRef: 'p', folder: FOLDER, command: 'claude --permission-mode default', title: 'Payments central' });
    expect(result.data).toMatchObject({ centralId: 'central-new', sessionId: 'card-new', kind: 'room', scopeRef: 'p', filed: true });
    expect(result.summary).toContain('task_delegate to: "central-new"');
    // Its card goes into its room, as the person's + files it.
    expect(filed).toEqual([{ terminalId: 'term-new', roomId: 'p' }]);
  });

  it('a folder the CLI never worked in is not trusted by AASC, and the card says the person will be asked', async () => {
    const fresh = await confirmOf(global, { kind: 'project', folder: FOLDER });
    expect(fresh?.detail).toContain('whether to trust it');
    await run('central_create', { kind: 'project', folder: FOLDER }, ctxFor(global));
    expect(launched[0].knownFolder).toBe(false);

    known = [FOLDER];
    const knownAsk = await confirmOf(global, { kind: 'project', folder: FOLDER });
    expect(knownAsk?.detail).not.toContain('trust');
    await run('central_create', { kind: 'project', folder: FOLDER }, ctxFor(global));
    expect(launched[1].knownFolder).toBe(true);
    expect(filed).toEqual([]);
  });

  it('opens nothing while the plan window is over 90 % used', async () => {
    planPct = 95;
    expect((await runRefused('central_create', { kind: 'project', folder: FOLDER }, ctxFor(global))).code).toBe('BUDGET');
    expect(launched).toEqual([]);
  });

  it('a project central the person started under another spelling of the folder holds it', async () => {
    const byLink = makeCentral('project', LINK, { centralId: 'central-link', terminalId: 'term-link' });
    const err = await runRefused('central_create', { kind: 'project', folder: LINK }, ctxFor(global, [global, byLink]));
    expect(err.hint).toContain('central-link');
    expect(launched).toEqual([]);
  });

  it('a global central starts a project central for a folder; its scope is the folder', async () => {
    await run('central_create', { kind: 'project', folder: FOLDER, cli: 'claude', effort: 'high' }, ctxFor(global));
    expect(launched[0]).toMatchObject({ kind: 'project', scopeRef: FOLDER, effort: 'high', title: 'payments central' });
  });

  it('a room central starts its sub-room’s central, by path', async () => {
    await run('central_create', { kind: 'room', room: 'Payments / API', folder: FOLDER }, ctxFor(roomP));
    expect(launched[0]).toMatchObject({ kind: 'room', scopeRef: 'c', title: 'Payments / API central' });
  });

  it('a room central may not start a central two levels down, for another room, or a project central', async () => {
    expect((await runRefused('central_create', { kind: 'room', room: 'g', folder: FOLDER }, ctxFor(roomP))).code).toBe('DENIED');
    expect((await runRefused('central_create', { kind: 'room', room: 'p', folder: FOLDER }, ctxFor(roomP))).code).toBe('DENIED');
    expect((await runRefused('central_create', { kind: 'project', folder: FOLDER }, ctxFor(roomP))).code).toBe('DENIED');
    expect(launched).toEqual([]);
  });

  it('a project central starts none', async () => {
    const err = await runRefused('central_create', { kind: 'room', room: 'Payments', folder: FOLDER }, ctxFor(project));
    expect(err.code).toBe('INVALID');
    expect(launched).toEqual([]);
  });

  it('a room that has a central is refused, pointing at task_delegate to it', async () => {
    const err = await runRefused('central_create', { kind: 'room', room: 'Payments', folder: FOLDER }, ctxFor(global, [global, roomP]));
    expect(err.code).toBe('INVALID');
    expect(err.message).toBe('That room has a central already.');
    expect(err.hint).toContain('task_delegate with to: "central-p"');
    expect(launched).toEqual([]);
  });

  it('refuses the home folder and an effort the CLI does not take before any card', async () => {
    expect((await runRefused('central_create', { kind: 'project', folder: HOME }, ctxFor(global))).code).toBe('DENIED');
    expect((await runRefused('central_create', { kind: 'project', folder: FOLDER, cli: 'codex', effort: 'max' }, ctxFor(global))).code).toBe('INVALID');
    expect((await runRefused('central_create', { kind: 'room', folder: FOLDER }, ctxFor(global))).code).toBe('INVALID');
    expect((await runRefused('central_create', { kind: 'project', room: 'p', folder: FOLDER }, ctxFor(global))).code).toBe('INVALID');
    expect(launched).toEqual([]);
  });
});

describe('prompt_send into another central (Dec 23 2026)', () => {
  const send = (from: CentralRecord, to: CentralRecord, centrals: CentralRecord[]) => {
    const h = makeCtx({ central: from, rooms: ROOMS, centrals, sessions: centrals.map(cardOf), routes: { [`POST /sessions/card-${to.centralId}/prompt`]: ok({ ok: true }) } });
    // By its central id, as task_delegate takes one: the card need not be filed in the caller's room.
    return { h, args: { to: to.centralId, text: 'Check the payment retries.' } };
  };

  it('a global central types into a room central’s own session, named by session or by central id', async () => {
    for (const to of ['card-central-p', 'central-p']) {
      const { h, args } = send(global, roomP, [global, roomP]);
      const result = await run('prompt_send', { ...args, to }, h.ctx);
      expect((result.data as { sent: number }).sent, to).toBe(1);
      expect(h.client.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /sessions/card-central-p/prompt']);
    }
  });

  it('never presses Esc in another central (mode interrupt)', async () => {
    const { h, args } = send(global, roomP, [global, roomP]);
    const err = await runRefused('prompt_send', { ...args, mode: 'interrupt' }, h.ctx);
    expect(err.code).toBe('INVALID');
    expect(h.client.calls).toEqual([]);
  });

  it('never types into the Agenda session', async () => {
    const agenda = makeCentral('agenda', null, { centralId: 'central-a', terminalId: 'term-a' });
    const { h, args } = send(global, agenda, [global, agenda]);
    expect((await runRefused('prompt_send', args, h.ctx)).code).toBe('INVALID');
    expect(h.client.calls).toEqual([]);
  });

  it('a central named by its id and by its session is one target, refused before anything is typed', async () => {
    const { h } = send(global, roomP, [global, roomP]);
    expect((await runRefused('prompt_send', { to: ['central-p', 'card-central-p'], text: 'twice?' }, h.ctx)).code).toBe('INVALID');
    expect(h.client.calls).toEqual([]);
  });

  it('a prompt into another central is a link of the chain for 30 minutes', async () => {
    const { h, args } = send(global, roomP, [global, roomP]);
    await run('prompt_send', args, h.ctx);
    expect(recentPromptHops(NOW)).toEqual([{ centralId: 'central-g', terminalId: 'term-p' }]);
    expect(handOffDepth('central-p', [global, roomP], recentPromptHops(NOW))).toBe(2);
    expect(recentPromptHops(NOW + PROMPT_HOP_TTL_MS)).toEqual([]);
  });

  it('command_run never goes into another central', async () => {
    const { h } = send(global, roomP, [global, roomP]);
    expect((await runRefused('command_run', { id: 'card-central-p', name: '/compact' }, h.ctx)).code).toBe('INVALID');
  });

  it('a room central types into its sub-room’s central, never another room’s', async () => {
    const down = send(roomP, roomC, [roomP, roomC, roomX]);
    expect(((await run('prompt_send', down.args, down.h.ctx)).data as { sent: number }).sent).toBe(1);

    const across = send(roomP, roomX, [roomP, roomC, roomX]);
    expect((await runRefused('prompt_send', across.args, across.h.ctx)).code).toBe('INVALID');
    expect(across.h.client.calls).toEqual([]);
  });

  it('never upward, never into another global central, never from a project central', async () => {
    const up = send(roomC, roomP, [roomP, roomC]);
    expect((await runRefused('prompt_send', up.args, up.h.ctx)).code).toBe('INVALID');
    const peer = send(global, otherGlobal, [global, otherGlobal]);
    expect((await runRefused('prompt_send', peer.args, peer.h.ctx)).code).toBe('INVALID');
    const fromProject = send(project, roomP, [project, roomP]);
    expect((await runRefused('prompt_send', fromProject.args, fromProject.h.ctx)).code).toBe('INVALID');
    expect(fromProject.h.client.calls).toEqual([]);
  });

  it('a person typing in the central below holds it, as any steer', async () => {
    const h = makeCtx({
      central: global,
      rooms: ROOMS,
      centrals: [global, roomP],
      sessions: [global, roomP].map(cardOf),
      controller: () => ({ clientId: 'browser-1', lastInputAt: NOW - 5_000 }) as never,
    });
    expect((await runRefused('prompt_send', { to: 'card-central-p', text: 'hi' }, h.ctx)).code).toBe('HUMAN_ACTIVE');
  });
});

describe('a chain of hand-offs stops at three centrals', () => {
  const centrals = [global, roomP, roomC];
  const open = (giver: CentralRecord, to: CentralRecord) => ({ centralId: giver.centralId, terminalId: to.terminalId as string });

  it('counts the centrals whose open tasks lead to this one', () => {
    expect(MAX_CHAIN_CENTRALS).toBe(3);
    expect(handOffDepth('central-g', centrals, [])).toBe(1);
    expect(handOffDepth('central-p', centrals, [open(global, roomP)])).toBe(2);
    expect(handOffDepth('central-c', centrals, [open(global, roomP), open(roomP, roomC)])).toBe(3);
    notePromptHop('central-p', 'term-c', NOW);
    expect(handOffDepth('central-c', centrals, [open(global, roomP), ...recentPromptHops(NOW)])).toBe(3);
    // A loop in the records (never made by the rails) still ends.
    expect(handOffDepth('central-p', centrals, [open(roomC, roomP), open(roomP, roomC)])).toBe(2);
  });

  it('the policy refuses the fourth central, and lets the third through', () => {
    const rails = (depth: number): SteerContext => ({
      inScope: () => true,
      controller: () => null,
      isLocked: () => false,
      isOpsTerminal: () => false,
      parentRoomId: (id) => ROOMS.find((r) => r.id === id)?.parentId ?? null,
      handOffDepth: () => depth,
      now: () => NOW,
    });
    expect(() => assertMayHandOff(roomP, roomC, cardOf(roomC), rails(2))).not.toThrow();
    let refusal: unknown = null;
    try {
      assertMayHandOff(roomP, roomC, cardOf(roomC), rails(3));
    } catch (err) {
      refusal = err;
    }
    expect(refusal).toBeInstanceOf(SteerRefusal);
    expect((refusal as SteerRefusal).code).toBe('INVALID');
    expect((refusal as SteerRefusal).message).toContain('Too many hand-offs');
  });
});
