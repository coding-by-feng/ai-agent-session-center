// The two built-in seats: one of each, adopted or started, remembered, never two agents.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../src/types/session.js';
import { createBuiltinSeats, type SeatLaunch } from '../../server/mcp/builtinSeats.js';
import { createCentralRegistry } from '../../server/mcp/centrals.js';
import { offerResources } from '../../server/mcp/resourceDefs.js';
import { builtinSeatFolder, isAgendaFolder } from '../../server/mcp/runtime.js';
import { applyCentralLaunch, restrictAgendaLaunch, stripCentralLaunch } from '../../server/mcp/launch.js';
import { allTools, MCP_MAX_PHASE, toolsFor } from '../../server/mcp/registry.js';
import { centralInstructions } from '../../server/mcp/instructions.js';
import { inertAgendaMarker, prepareCentralLaunch, relaunchCentralOrPlain } from '../../server/mcp/centralLaunch.js';
import { isInScope } from '../../server/mcp/scope.js';
import { ALL_TOOLSETS } from '../../server/mcp/types.js';
import { globalInput, roomInput } from './centralFixtures.js';

let dir: string;
let file: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'aasc-seats-')); file = join(dir, 'seats.json'); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function world() {
  const registry = createCentralRegistry();
  let cards: Session[] = [];
  const addCard = (centralId: string, over: Partial<Session> = {}): Session => {
    const r = registry.byId(centralId)!;
    const card = { sessionId: `s-${cards.length}`, status: 'idle', lastActivityAt: cards.length, terminalId: r.terminalId,
      central: { centralId, kind: r.kind, scopeRef: null }, ...over } as unknown as Session;
    cards = [...cards, card];
    return card;
  };
  let n = 0;
  const launch = vi.fn(async (l: SeatLaunch) => {
    // As the wiring does: Cleanup is a global central with its own name.
    const kind = l.seat === 'cleanup' ? 'global' as const : l.seat;
    const record = registry.mint({ centralId: l.centralId, kind, scopeRef: null, cli: l.cli, permissionMode: null, ...(l.seat === 'cleanup' ? { name: 'Cleanup' } : {}) });
    await Promise.resolve();
    registry.attachTerminal(record.centralId, `term-${++n}`);
    return { centralId: record.centralId, sessionId: addCard(record.centralId).sessionId };
  });
  const dead = new Set<string>();
  const make = () => createBuiltinSeats({ file, registry, sessions: () => cards, isTerminalLive: (t) => !dead.has(t), launch });
  return { card: undefined as unknown as Session, registry, launch, addCard, dead, make, setCards: (f: (c: Session[]) => Session[]) => { cards = f(cards); } };
}

describe('built-in seats', () => {
  it('tells its listeners once a first Cleanup start records the seat, after the mint announced the central', async () => {
    const w = world();
    const seats = w.make();
    const seen: Array<string | null> = [];
    // What a window learns on each registry change and each seat change: is the Cleanup central tagged yet?
    const tag = (): string | null => {
      const c = w.registry.list().find((r) => r.name === 'Cleanup');
      return c ? seats.seatOf(c.centralId) : null;
    };
    w.registry.onChange(() => seen.push(tag()));
    seats.onChange(() => seen.push(tag()));
    await seats.start('cleanup');
    expect(seen.at(-1)).toBe('cleanup');
  });

  it('two starts at once launch one agent', async () => {
    const w = world();
    const seats = w.make();
    const [a, b] = await Promise.all([seats.start('agenda'), seats.start('agenda')]);
    expect(a).toBe(b);
    expect(w.launch).toHaveBeenCalledTimes(1);
    expect(await seats.start('agenda')).toBe(a);
    expect(w.launch).toHaveBeenCalledTimes(1);
  });

  it('a failed start can be tried again', async () => {
    const w = world();
    const seats = w.make();
    w.launch.mockRejectedValueOnce(new Error('no pty'));
    await expect(seats.start('global')).rejects.toThrow('no pty');
    await seats.start('global');
    expect(w.launch).toHaveBeenCalledTimes(2);
  });

  it('adopts the first global central, not a room one, and keeps it across a restart', () => {
    const w = world();
    const seats = w.make();
    w.registry.mint(roomInput('r1'));
    const g = w.registry.mint(globalInput());
    const other = w.registry.mint(globalInput());
    expect(seats.seatOf(g.centralId)).toBe('global');
    expect(seats.seatOf(other.centralId)).toBeNull();
    expect(w.make().seatOf(g.centralId)).toBe('global');
  });

  it('starts again under the same id with the model it ran, after it stopped', async () => {
    const w = world();
    const seats = w.make();
    await seats.start('agenda');
    const first = w.launch.mock.calls[0][0];
    expect(first).toMatchObject({ cli: 'claude', model: 'sonnet', effort: 'medium' });
    w.setCards((c) => c.map((s) => ({ ...s, model: 'opus', effortLevel: 'high' })));
    const id = w.registry.list()[0].centralId;
    w.registry.revoke(id);
    await seats.start('agenda');
    expect(w.launch.mock.calls[1][0]).toMatchObject({ centralId: id, model: 'opus', effort: 'high' });
  });

  it('never hands a shell-unsafe model to a launch', async () => {
    const w = world();
    writeFileSync(file, JSON.stringify({ agenda: { model: 'x; rm -rf', effort: '$(id)', cli: 'codex' } }));
    await w.make().start('agenda');
    expect(w.launch.mock.calls[0][0]).toMatchObject({ cli: 'claude', model: 'sonnet', effort: 'medium' });
  });

  it('an ended card behind a live shell is not a running seat', async () => {
    const w = world();
    const seats = w.make();
    await seats.start('agenda');
    w.setCards((c) => c.map((s) => ({ ...s, status: 'ended' as const })));
    expect(seats.running(w.registry.list()[0].centralId)).toBeNull();
    await seats.start('agenda');
    expect(w.launch).toHaveBeenCalledTimes(2);
  });

  it('answers the card in the live terminal, not a stale one with the same central id', async () => {
    const w = world();
    const seats = w.make();
    const live = await seats.start('agenda');
    w.addCard(w.registry.list()[0].centralId, { terminalId: null });
    expect(await seats.start('agenda')).toBe(live);
  });

  it('a damaged file is no seats, and what is written holds no token', async () => {
    writeFileSync(file, '{oops');
    const w = world();
    await w.make().start('agenda');
    expect(readFileSync(file, 'utf8')).not.toContain('aasc_mcp_');
  });
});

describe('the agenda central', () => {
  it('has the agenda tools, scope_get and confirm_wait only, whatever its toolsets say', () => {
    const tools = toolsFor({ kind: 'agenda', toolsets: [...ALL_TOOLSETS] }, MCP_MAX_PHASE);
    expect(tools.map((t) => t.name).sort()).toEqual(
      ['agenda_add', 'agenda_delete', 'agenda_link_session', 'agenda_list', 'agenda_set_status', 'agenda_toggle', 'agenda_unlink_session', 'agenda_update', 'confirm_wait', 'scope_get']);
    const record = createCentralRegistry().mint({ kind: 'agenda', scopeRef: null, cli: 'claude', permissionMode: null });
    for (const { def, tool } of offerResources(record, toolsFor(record, MCP_MAX_PHASE, allTools()))) {
      expect(tool, `${JSON.stringify(def.uri ?? def)} has no tool behind it`).not.toBeNull();
    }
  });

  it('sees no session', () => {
    expect(isInScope({ kind: 'agenda', scopeRef: null }, { sessionId: 'x', projectPath: '/a' } as Session, [])).toBe(false);
  });

  it('is one of a kind', () => {
    const r = createCentralRegistry();
    r.mint({ kind: 'agenda', scopeRef: null, cli: 'claude', permissionMode: null });
    expect(() => r.mint({ kind: 'agenda', scopeRef: null, cli: 'claude', permissionMode: null })).toThrow(/already running/);
  });

  it('refuses Codex, whose own tools it could not take away', () => {
    expect(() => prepareCentralLaunch({ kind: 'agenda' }, { command: 'codex', permissionMode: null, workingDir: '/x', isLocal: true, roomExists: () => true }))
      .toThrow(/claude/i);
  });

  it('a relaunch that cannot be its central stays limited, and leaves the live one alone', () => {
    const plan = relaunchCentralOrPlain({ kind: 'agenda', centralId: 'c-1' },
      { command: 'claude', permissionMode: null, workingDir: '/x', isLocal: true, roomExists: () => true, tmux: true }, 's', { own: null, isLive: () => false });
    expect(plan.central?.kind).toBe('agenda');
    expect(plan.central?.centralId).not.toBe('c-1');
    expect(plan.dropped).toBeUndefined();
  });

  it('its playbook names its tools and no session tool', () => {
    const text = centralInstructions('agenda', MCP_MAX_PHASE);
    expect(text).toContain('agenda_list');
    expect(text).not.toMatch(/session_list|task_delegate|session_create/);
    expect(text.length).toBeLessThan(1500);
  });

  it('launches with no tools but AASC’s, on both halves of a resume line, once', () => {
    const line = "claude --model sonnet --resume 'x' || claude --model sonnet\r";
    const out = restrictAgendaLaunch(applyCentralLaunch(line, { port: 3333 }));
    expect(out.match(/--tools=TodoWrite --strict-mcp-config --allowedTools=mcp__aasc/g)).toHaveLength(2);
    expect(restrictAgendaLaunch(out)).toBe(out);
    expect(stripCentralLaunch(out)).toBe(line);
  });

  it('takes away a bypass a stored command carries, and any wider tool list', () => {
    const out = restrictAgendaLaunch('claude --dangerously-skip-permissions --allow-dangerously-skip-permissions --permission-mode bypassPermissions --tools default --allowedTools Bash --model sonnet\r');
    expect(out).not.toMatch(/dangerously|bypass|default|Bash/);
    expect(out).toContain('--model sonnet');
  });

  it('keeps only the flags it knows, whatever the stored command carries', () => {
    const out = restrictAgendaLaunch(applyCentralLaunch("claude --settings './mine.json' --mcp-config ./mine.json --agents '{}' --plugin-url http://x --effort high -n \"R&D; x\" --resume abc do it\r", { port: 3333 }));
    expect(out).not.toMatch(/mine|agents|plugin|do it/);
    for (const kept of ['--effort high', '-n "R&D; x"', '--resume abc', 'AASC_MCP_TOKEN']) expect(out).toContain(kept);
    expect(out.endsWith('\r')).toBe(true);
  });

  it.each(['node /opt/lib/claude.js --yolo\r', 'codex --yolo\r', 'FOO=1 claude\r', 'cd /x && claude\r', '\\claude\r', 'echo $(id)\r'])(
    'types its own line in place of one it cannot limit: %j', (line) => {
      expect(restrictAgendaLaunch(line)).toBe('claude --tools=TodoWrite --strict-mcp-config --allowedTools=mcp__aasc\r');
    });

  it('a fork stays a fork, an empty line stays empty', () => {
    expect(restrictAgendaLaunch("claude --resume 'x' --fork-session || claude --continue\r")).toMatch(/--resume 'x' --fork-session \|\| claude .* --continue\r$/);
    expect(restrictAgendaLaunch('')).toBe('');
  });

  it('keeps a popup’s quoted question, and lets no quoted flag through', () => {
    const q = "'what'\\''s\nthis; $(x)?'";
    expect(restrictAgendaLaunch(`claude --resume 'x' --fork-session ${q} --model opus\r`)).toContain(`--fork-session ${q} --model opus`);
    const out = restrictAgendaLaunch("claude --resume '--dangerously-skip-permissions' -n \"--tools=default\" '--settings=x'\r");
    expect(out).not.toMatch(/dangerously|default|settings/);
  });

  it('a path to claude is the same claude', () => {
    expect(restrictAgendaLaunch('/opt/bin/claude --model opus\r')).toContain('claude --tools=TodoWrite --strict-mcp-config --allowedTools=mcp__aasc --model opus');
  });

  it('whatever launches in its folder is limited (fork, popup, history), nothing beside it', () => {
    const home = builtinSeatFolder('agenda');
    expect(isAgendaFolder(home)).toBe(true);
    expect(isAgendaFolder(join(home, 'sub'))).toBe(true);
    expect(isAgendaFolder(`${home}-2`)).toBe(false);
    expect(isAgendaFolder(builtinSeatFolder('global'))).toBe(false);
    expect(isAgendaFolder(undefined)).toBe(false);
  });

  it('an inert marker never becomes a central', () => {
    expect(() => prepareCentralLaunch(inertAgendaMarker(), { command: 'claude', permissionMode: null, workingDir: '/x', isLocal: true, roomExists: () => true })).toThrow();
  });
});

describe('a seat being changed', () => {
  it('a Codex global keeps no Claude model', async () => {
    const w = world();
    const seats = w.make();
    const g = w.registry.mint(globalInput({ cli: 'codex' }));
    w.registry.revoke(g.centralId);
    await seats.start('global');
    expect(w.launch.mock.calls[0][0]).toMatchObject({ cli: 'codex', model: undefined, effort: undefined });
  });

  it('does not start over a restart under way', async () => {
    const w = world();
    const seats = createBuiltinSeats({ file, registry: w.registry, sessions: () => [w.card], isTerminalLive: () => true, launch: w.launch, isRestarting: () => true } as never);
    const r = w.registry.mint({ kind: 'agenda', scopeRef: null, cli: 'claude', permissionMode: null });
    w.card = w.addCard(r.centralId);
    await expect(seats.start('agenda')).rejects.toThrow(/restarting/i);
    expect(w.launch).not.toHaveBeenCalled();
  });

  it('a card of a seat that runs elsewhere may not be relaunched; the seat’s own may', async () => {
    const w = world();
    const seats = w.make();
    const id = await seats.start('agenda');
    const centralId = w.registry.list()[0].centralId;
    const old = w.addCard(centralId, { terminalId: null });
    expect(seats.heldElsewhere(old)).toBe(id);
    expect(seats.heldElsewhere({ ...old, sessionId: id })).toBeNull();
    expect(seats.heldElsewhere({ sessionId: 'x' } as Session)).toBeNull();
  });
});

// Dec 8 2026: the agent is chosen on Start, and a third seat, Cleanup, is a global central of its own.
describe('choosing the agent, and the Cleanup seat', () => {
  it('starts Global with Codex when asked, keeps it, and drops the Claude model', async () => {
    const w = world();
    const seats = w.make();
    await seats.start('global', { cli: 'codex' });
    expect(w.launch.mock.calls[0][0]).toMatchObject({ seat: 'global', cli: 'codex', model: undefined, effort: undefined });
    expect(JSON.parse(readFileSync(file, 'utf8')).global).toMatchObject({ cli: 'codex' });
  });

  it('switching back to Claude after a stop relaunches the same central with Claude\'s defaults', async () => {
    const w = world();
    const seats = w.make();
    await seats.start('global', { cli: 'codex' });
    const first = w.launch.mock.calls[0][0];
    w.dead.add('term-1');
    await seats.start('global', { cli: 'claude' });
    const second = w.launch.mock.calls[1][0];
    expect(second).toMatchObject({ cli: 'claude', model: 'sonnet', effort: 'medium' });
    expect(second.centralId).toBe(w.registry.list().find((c) => c.cli === 'claude')?.centralId);
    expect(first.seat).toBe('global');
  });

  it('a running seat is opened, not restarted, whatever agent is asked for', async () => {
    const w = world();
    const seats = w.make();
    const id = await seats.start('global');
    expect(await seats.start('global', { cli: 'codex' })).toBe(id);
    expect(w.launch).toHaveBeenCalledTimes(1);
  });

  it('starts Global with OpenCode when asked, keeps it, and gives it no model or effort (Dec 17 2026)', async () => {
    const w = world();
    const seats = w.make();
    await seats.start('global', { cli: 'opencode' });
    expect(w.launch.mock.calls[0][0]).toMatchObject({ seat: 'global', cli: 'opencode', model: undefined, effort: undefined });
    expect(JSON.parse(readFileSync(file, 'utf8')).global).toMatchObject({ cli: 'opencode' });
    w.dead.add('term-1');
    await w.make().start('global');
    expect(w.launch.mock.calls[1][0]).toMatchObject({ cli: 'opencode' });
  });

  it('Agenda stays Claude when OpenCode is asked for', async () => {
    const w = world();
    await w.make().start('agenda', { cli: 'opencode' });
    expect(w.launch.mock.calls[0][0]).toMatchObject({ seat: 'agenda', cli: 'claude' });
  });

  it('Agenda stays Claude even when Codex is asked for', async () => {
    const w = world();
    const seats = w.make();
    await seats.start('agenda', { cli: 'codex' });
    expect(w.launch.mock.calls[0][0]).toMatchObject({ seat: 'agenda', cli: 'claude' });
  });

  it('Cleanup is never adopted from a global central, and Global never adopts Cleanup\'s', async () => {
    const w = world();
    const seats = w.make();
    const cleanupSession = await seats.start('cleanup');
    const cleanupId = w.registry.list().find((c) => c.name === 'Cleanup')!.centralId;
    expect(seats.seatOf(cleanupId)).toBe('cleanup');
    expect(seats.running(cleanupId)).toBe(cleanupSession);
    // Global is empty: a new global central is adopted, Cleanup's is not.
    const g = w.registry.mint(globalInput());
    expect(seats.seatOf(g.centralId)).toBe('global');
    expect(w.make().seatOf(cleanupId)).toBe('cleanup');
  });
});

