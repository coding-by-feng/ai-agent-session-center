// test/mcp/centralRespawnMapping.test.ts — a central killed from outside comes back as itself (Jan 2 2027).
//
// What happened: a script killed 18 Claude sessions by pid. Two Global centrals, run from AASC's own folder under
// `Application Support`, lost their conversation and then their central:
//   1. the restore typed `claude --resume 'id' || claude`, although the transcript was on disk: the route never told
//      the builder the folder, and a folder with a space never matched the one Claude files it under. The kill made
//      the first half fail, the shell started a blank claude, and the card was re-keyed to it;
//   2. that one was killed too; the pinned respawn asked for the card back and was told its central "is live in
//      another session's terminal", which was the card's OWN terminal, with nothing but its shell left in it.
//
// The real routes and session store; no process or PTY is real. HOME and CODEX_HOME are scratch folders.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalConfig } from '../../src/types/terminal.js';
import type { Session } from '../../src/types/session.js';
import { buildRespawnBody } from '../../src/lib/pinnedRespawn.js';
import { centrals } from '../../server/mcp/centrals.js';
import { makeDataDir, REMOTE, startApi, uuidFor, type ApiServer } from './centralRouteFixtures.js';

vi.mock('node-pty', async () => (await import('./fakePty.js')).nodePtyModule);

vi.mock('../../server/db.js', () => ({
  upsertSession: vi.fn(),
  updateSessionTitle: vi.fn(),
  updateSessionSummary: vi.fn(),
  updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(),
  migrateSessionId: vi.fn(),
  getPromptsForSession: vi.fn(() => []),
  insertFullPrompt: vi.fn(),
  getRecentSessions: vi.fn(() => []),
  getSessionById: vi.fn(() => null),
  deleteSession: vi.fn(),
  default: {},
}));

const log = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  debugJson: vi.fn(),
  isDebug: false,
}));
vi.mock('../../server/logger.js', () => ({ default: log }));

// The store starts its monitors when it is imported. Kept, so a test can run the 15 s dead-process check when it wants.
const everyFifteen = vi.hoisted(() => {
  const ticks: Array<() => unknown> = [];
  const real = globalThis.setInterval;
  globalThis.setInterval = ((fn: () => unknown, ms?: number, ...rest: unknown[]) => {
    if (ms === 15_000) ticks.push(fn);
    return (real as (...a: unknown[]) => unknown)(fn, ms, ...rest);
  }) as typeof globalThis.setInterval;
  return ticks;
});

const mocks = vi.hoisted(() => ({
  findClaudeProcess: vi.fn(),
  terminateProcessTree: vi.fn(),
  createTerminal: vi.fn(),
  writeWhenReady: vi.fn(),
  writeToTerminal: vi.fn(),
  getTerminals: vi.fn(),
  closeTerminal: vi.fn(),
  closeTerminalAndWait: vi.fn(),
  consumePendingLink: vi.fn(),
  maybeInjectUltracode: vi.fn(),
  getTerminalRelaunchSettings: vi.fn(),
  isTmuxBackedTerminal: vi.fn(),
  injectClaudeCommandsWhenReady: vi.fn(),
  broadcast: vi.fn(),
  getTerminalShellPids: vi.fn(),
}));

// NEVER let this file reach a real process: restart stops the agent in the old terminal.
vi.mock('../../server/sessionStore.js', async () => {
  const actual = await vi.importActual<typeof import('../../server/sessionStore.js')>(
    '../../server/sessionStore.js',
  );
  return { ...actual, findClaudeProcess: mocks.findClaudeProcess };
});
vi.mock('../../server/processMonitor.js', async () => {
  const actual = await vi.importActual<typeof import('../../server/processMonitor.js')>(
    '../../server/processMonitor.js',
  );
  return { ...actual, terminateProcessTree: mocks.terminateProcessTree };
});
vi.mock('../../server/sshManager.js', async () => {
  const actual = await vi.importActual<typeof import('../../server/sshManager.js')>(
    '../../server/sshManager.js',
  );
  return {
    ...actual,
    createTerminal: mocks.createTerminal,
    writeWhenReady: mocks.writeWhenReady,
    writeToTerminal: mocks.writeToTerminal,
    getTerminals: mocks.getTerminals,
    getTerminalShellPids: mocks.getTerminalShellPids,
    closeTerminal: mocks.closeTerminal,
    closeTerminalAndWait: mocks.closeTerminalAndWait,
    consumePendingLink: mocks.consumePendingLink,
    maybeInjectUltracode: mocks.maybeInjectUltracode,
    getTerminalRelaunchSettings: mocks.getTerminalRelaunchSettings,
    isTmuxBackedTerminal: mocks.isTmuxBackedTerminal,
    injectClaudeCommandsWhenReady: mocks.injectClaudeCommandsWhenReady,
  };
});
vi.mock('../../server/wsManager.js', async () => {
  const actual = await vi.importActual<typeof import('../../server/wsManager.js')>(
    '../../server/wsManager.js',
  );
  return { ...actual, broadcast: mocks.broadcast };
});

const realProcessKill = process.kill.bind(process);
const killGuard = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
  if (signal === 0) return realProcessKill(pid, 0);
  throw new Error(`centralRespawnMapping.test must never signal a real process (pid ${pid})`);
}) as typeof process.kill);

let api: ApiServer;
let store: typeof import('../../server/sessionStore.js');
let data: ReturnType<typeof makeDataDir>;
let home = '';
const saved = { APP_USER_DATA: process.env.APP_USER_DATA, HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME };

const live = new Set<string>();
let n = 0;
let DIR = '';
let ID = '';

beforeAll(async () => {
  data = makeDataDir();
  home = mkdtempSync(join(tmpdir(), 'aasc-central-home-'));
  process.env.APP_USER_DATA = data.dir;
  process.env.HOME = home;
  process.env.CODEX_HOME = join(home, '.codex');
  api = await startApi();
  store = await import('../../server/sessionStore.js');
});

afterAll(async () => {
  killGuard.mockRestore();
  await api.close();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  data.remove();
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => {
  n += 1;
  // The shape of the folder AASC's built-in Global runs in: a space, which Claude files as a dash.
  DIR = join(home, 'Library/Application Support/aasc/builtin', `global${n}`);
  ID = uuidFor(5000 + n);
  mkdirSync(DIR, { recursive: true });
  for (const mock of Object.values(mocks)) mock.mockReset();
  let seq = 0;
  mocks.createTerminal.mockImplementation(async (cfg: TerminalConfig) => {
    const terminalId = `term-respawn-${n}-${++seq}`;
    if (cfg.central && centrals.byId(cfg.central.centralId)) centrals.attachTerminal(cfg.central.centralId, terminalId);
    live.add(terminalId);
    return terminalId;
  });
  mocks.getTerminals.mockImplementation(() => [...live].map((terminalId) => ({ terminalId, isOps: false })));
  // Invented pids, above any real one: each shell has no children, as one whose agent died.
  mocks.getTerminalShellPids.mockImplementation(() => [...live].map((terminalId, i) => ({ terminalId, pid: 4_300_000 + i })));
  mocks.writeWhenReady.mockResolvedValue(true);
  mocks.closeTerminalAndWait.mockResolvedValue(true);
  mocks.isTmuxBackedTerminal.mockReturnValue(false);
  mocks.getTerminalRelaunchSettings.mockReturnValue({});
  mocks.findClaudeProcess.mockReturnValue(null);
  mocks.terminateProcessTree.mockResolvedValue(true);
});

afterEach(() => {
  for (const record of centrals.list()) centrals.revoke(record.centralId);
  live.clear();
});

/** Claude's saved conversation: every character of the folder that is no letter or digit becomes a dash. */
function saveClaudeTranscript(id: string, dir: string): void {
  const folder = join(home, '.claude/projects', dir.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${id}.jsonl`), '{"type":"user","message":{"role":"user","content":"hi"}}\n');
}

const typed = (): string[] => mocks.writeWhenReady.mock.calls.map(([, line]) => String(line).trim());
const warnings = (): string => log.warn.mock.calls.map((call) => call.join(' ')).join('\n');

/** A pinned Global central with a conversation, as the app builds one: launched, then re-keyed by its first hook. */
async function pinnedCentral(id = ID): Promise<Session> {
  const { json } = await api.call('POST', '/terminals', {
    host: 'localhost', workingDir: DIR, command: 'claude', sessionTitle: `Business ${n}`, forceNew: true, pinned: true,
    central: { kind: 'global' },
  });
  store.handleEvent({
    session_id: id, hook_event_name: 'SessionStart', agent_terminal_id: String(json.terminalId), cwd: DIR,
    tty_path: '/dev/ttys009', startup_command: 'claude', claude_pid: 800000 + n,
  } as never);
  mocks.createTerminal.mockClear();
  mocks.writeWhenReady.mockClear();
  log.warn.mockClear();
  return store.getSession(id)!;
}

/** The agent is killed: its hook reports the end, and the shell it ran in stays open. */
const agentDies = (id: string): void => {
  store.handleEvent({ session_id: id, hook_event_name: 'SessionEnd', reason: 'other' } as never);
};

describe('a restore whose conversation is on disk types no blank fallback', () => {
  const restore = (extra: Record<string, unknown> = {}) => api.call('POST', '/terminals', {
    host: 'localhost', workingDir: DIR, command: 'claude', startupCommand: 'claude', sessionTitle: `Restored ${n}`,
    originalSessionId: ID, resumeSessionId: ID, ...extra,
  });

  it('Claude, in a folder with a space: a killed resume leaves the shell, never a blank session', async () => {
    saveClaudeTranscript(ID, DIR);
    expect((await restore()).status).toBe(200);
    expect(typed()).toHaveLength(1);
    expect(typed()[0]).toContain(`--resume '${ID}'`);
    expect(typed()[0]).not.toContain('||');
  });

  it('Claude, in a folder given with ~', async () => {
    mkdirSync(join(home, 'Work Notes'), { recursive: true });
    saveClaudeTranscript(ID, join(home, 'Work Notes'));
    await restore({ workingDir: '~/Work Notes' });
    expect(typed()[0]).not.toContain('||');
  });

  it('Claude with no transcript, or one of another folder, keeps the fallback', async () => {
    saveClaudeTranscript(ID, join(home, 'Elsewhere'));
    await restore();
    expect(typed()[0]).toContain(`--resume '${ID}' || claude`);
  });

  it('a folder that is gone keeps the fallback: claude would look for the conversation in another one', async () => {
    saveClaudeTranscript(ID, DIR);
    rmSync(DIR, { recursive: true });
    await restore();
    expect(typed()[0]).toContain('|| claude');
  });

  it('a remote host keeps the fallback: its conversations are not on this disk', async () => {
    saveClaudeTranscript(ID, DIR);
    await restore({ host: 'build.example.com', username: 'dev' });
    expect(typed()[0]).toContain('|| claude');
  });

  it('Codex: its rollout on disk drops the fallback, none keeps it', async () => {
    // A Codex thread id carries when it began (UUIDv7), which names the day folder its rollout is in.
    const began = new Date(2026, 11, 31, 9, 30);
    const thread = (tail: string) => {
      const ms = began.getTime().toString(16).padStart(12, '0');
      return `${ms.slice(0, 8)}-${ms.slice(8)}-7c91-a7c4-${tail}`;
    };
    const [known, unknown] = [thread('9e38e8680001'), thread('9e38e8680002')];
    const day = join(home, '.codex/sessions/2026/12/31');
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, `rollout-2026-12-31T09-30-00-${known}.jsonl`), '{}\n');
    const codex = { command: 'codex', startupCommand: 'codex --no-daemon' };
    await restore({ ...codex, originalSessionId: known, resumeSessionId: known });
    await restore({ ...codex, originalSessionId: unknown, resumeSessionId: unknown });
    expect(typed()[0]).toMatch(new RegExp(`resume '${known}'$`));
    expect(typed()[1]).toContain(`resume '${unknown}' || codex`);
  });
});

describe('a pinned central whose agent died comes back as that central', () => {
  it('its own old shell, still open, is no "other session": same conversation, same central, new token', async () => {
    const card = await pinnedCentral();
    saveClaudeTranscript(ID, DIR);
    const before = centrals.byId(card.central!.centralId)!;
    agentDies(ID);

    const { status, json } = await api.call('POST', '/terminals', buildRespawnBody(store.getSession(ID)!));

    expect(status).toBe(200);
    expect(warnings()).not.toContain('relaunched as a plain session');
    expect(mocks.createTerminal.mock.calls[0][0].central).toEqual(card.central);
    const after = centrals.byId(card.central!.centralId)!;
    expect(after.terminalId).toBe(json.terminalId);
    expect(after.token).not.toBe(before.token);
    expect(store.getSession(String(json.terminalId))?.central).toEqual(card.central);
    expect(typed()[0]).toMatch(new RegExp(`--resume '${ID}'$`));
  });

  it.each(['SessionStart', 'UserPromptSubmit'])('and is ONE card, on the new terminal, from the agent’s first hook (%s)', async (event) => {
    const card = await pinnedCentral();
    saveClaudeTranscript(ID, DIR);
    store.setSessionTitle(ID, 'NZ Business');
    store.setSessionRemark(ID, 'my note');
    store.setSessionRemoteVisible(ID, true);
    agentDies(ID);
    const { json } = await api.call('POST', '/terminals', buildRespawnBody(store.getSession(ID)!));
    const terminal = String(json.terminalId);

    store.handleEvent({
      session_id: ID, hook_event_name: event, agent_terminal_id: terminal, cwd: DIR, tty_path: '/dev/ttys009',
      startup_command: `claude --resume ${ID}`, claude_pid: 810000 + n, prompt: 'go on',
    } as never);

    expect(terminal).not.toBe(card.terminalId);
    expect(store.getSession(terminal)?.sessionId ?? ID).toBe(ID);
    const cards = Object.values(store.getAllSessions()).filter((s) => s.sessionId === terminal || s.sessionId === ID);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      sessionId: ID, terminalId: terminal, central: card.central, pinned: true, title: 'NZ Business', remark: 'my note', remoteVisible: true,
    });
    expect(cards[0].status).not.toBe('ended');
    expect(centrals.byId(card.central!.centralId)?.terminalId).toBe(terminal);
  });

  it.each([['before its last hook', true], ['and no hook ever says so', false]])('when the 15 s check finds it dead %s', async (_when, hookToo) => {
    const card = await pinnedCentral();
    saveClaudeTranscript(ID, DIR);
    expect(everyFifteen.length).toBeGreaterThan(0);
    for (const tick of everyFifteen) await tick();
    // The check ran, and took the terminal off the card.
    expect(store.getSession(ID)).toMatchObject({ status: 'ended', terminalId: null, lastTerminalId: card.terminalId });
    if (hookToo) agentDies(ID);

    const { json } = await api.call('POST', '/terminals', buildRespawnBody(store.getSession(ID)!));
    expect(warnings()).not.toContain('relaunched as a plain session');
    store.handleEvent({ session_id: ID, hook_event_name: 'SessionStart', agent_terminal_id: String(json.terminalId), cwd: DIR, tty_path: '/dev/ttys009' } as never);
    expect(store.getSession(ID)).toMatchObject({ terminalId: json.terminalId, central: card.central });
    // Its old shell is closed all the same.
    await vi.waitFor(() => expect(mocks.closeTerminal).toHaveBeenCalledWith(card.terminalId));
  });

  it('one card, and no ★ on it, when it had to come back as a plain session', async () => {
    const card = await pinnedCentral();
    saveClaudeTranscript(ID, DIR);
    agentDies(ID);
    const { json } = await api.call('POST', '/terminals', { ...buildRespawnBody(store.getSession(ID)!), central: undefined });
    store.handleEvent({ session_id: ID, hook_event_name: 'SessionStart', agent_terminal_id: String(json.terminalId), cwd: DIR, tty_path: '/dev/ttys009' } as never);
    expect(card.central).toBeDefined();
    expect(store.getSession(ID)).toMatchObject({ terminalId: json.terminalId });
    expect(store.getSession(ID)?.central).toBeUndefined();
  });

  it.each([[false, true], [true, undefined]])('the new card is no more visible than the old one, from the start (shared %s, private from teams %s)', async (remoteVisible, groupPrivate) => {
    const { setShareNewSessions } = await import('../../server/shareDefault.js');
    setShareNewSessions(true);
    try {
      await pinnedCentral();
      saveClaudeTranscript(ID, DIR);
      store.setSessionRemoteVisible(ID, remoteVisible);
      if (groupPrivate) store.setSessionGroupPrivate(ID, true);
      agentDies(ID);
      const { json } = await api.call('POST', '/terminals', buildRespawnBody(store.getSession(ID)!));
      const waiting = store.getSession(String(json.terminalId))!;
      expect(waiting).toMatchObject({ sessionId: json.terminalId, remoteVisible });
      expect(waiting.groupPrivate).toBe(groupPrivate);
    } finally {
      setShareNewSessions(false);
    }
  });

  it.each([['localhost', true], ['build.example.com', false]])('the shell the dead agent left on %s is closed: %s', async (host, closed) => {
    const launch = { host, username: 'dev', workingDir: DIR, command: 'claude', sessionTitle: `Shell ${n}`, forceNew: true, pinned: true };
    const hook = (terminal: unknown) => store.handleEvent({ session_id: ID, hook_event_name: 'SessionStart', agent_terminal_id: String(terminal), cwd: DIR, tty_path: '/dev/ttys009' } as never);
    const first = await api.call('POST', '/terminals', launch);
    hook(first.json.terminalId);
    agentDies(ID);
    const second = await api.call('POST', '/terminals', buildRespawnBody(store.getSession(ID)!));
    hook(second.json.terminalId);
    expect(store.getSession(ID)?.terminalId).toBe(second.json.terminalId);
    // ssh's own process has no children whatever runs on the other side.
    if (closed) await vi.waitFor(() => expect(mocks.closeTerminal).toHaveBeenCalledWith(first.json.terminalId));
    else { await new Promise((r) => setTimeout(r, 300)); expect(mocks.closeTerminal).not.toHaveBeenCalled(); }
  });

  it('sharing turned off while it waits for its first hook stays off', async () => {
    await pinnedCentral();
    saveClaudeTranscript(ID, DIR);
    store.setSessionRemoteVisible(ID, true);
    agentDies(ID);
    const { json } = await api.call('POST', '/terminals', buildRespawnBody(store.getSession(ID)!));
    store.setSessionRemoteVisible(String(json.terminalId), false);
    store.setSessionGroupPrivate(String(json.terminalId), true);
    store.handleEvent({ session_id: ID, hook_event_name: 'SessionStart', agent_terminal_id: String(json.terminalId), cwd: DIR, tty_path: '/dev/ttys009' } as never);
    expect(store.getSession(ID)).toMatchObject({ terminalId: json.terminalId, remoteVisible: false, groupPrivate: true });
  });

  it('a session kept from other devices stays so when its card comes back', async () => {
    await pinnedCentral();
    saveClaudeTranscript(ID, DIR);
    store.setSessionRemoteVisible(ID, false);
    agentDies(ID);
    const { json } = await api.call('POST', '/terminals', { ...buildRespawnBody(store.getSession(ID)!), remoteVisible: true });
    store.handleEvent({ session_id: ID, hook_event_name: 'SessionStart', agent_terminal_id: String(json.terminalId), cwd: DIR, tty_path: '/dev/ttys009' } as never);
    expect(store.getSession(ID)).toMatchObject({ terminalId: json.terminalId, remoteVisible: false });
  });

  it('a card whose agent still runs keeps its central: a second card does not take it', async () => {
    const card = await pinnedCentral();
    const token = centrals.byId(card.central!.centralId)!.token;
    const { json } = await api.call('POST', '/terminals', { ...buildRespawnBody(card), forceNew: true });
    // Answered with the running card when it holds the built-in Global seat, else with a new plain one.
    if (json.deduplicated) expect(json.terminalId).toBe(ID);
    else expect(store.getSession(String(json.terminalId))?.central).toBeUndefined();
    expect(centrals.byId(card.central!.centralId)).toMatchObject({ token, terminalId: card.terminalId });
  });

  it('an ended card does not take a central that runs in another card’s terminal', async () => {
    const holder = await pinnedCentral();
    const ended = uuidFor(5900 + n);
    const { json: other } = await api.call('POST', '/terminals', {
      host: 'localhost', workingDir: DIR, command: 'claude', sessionTitle: holder.title, forceNew: true, pinned: true,
    });
    store.handleEvent({ session_id: ended, hook_event_name: 'SessionStart', agent_terminal_id: String(other.terminalId), cwd: DIR, tty_path: '/dev/ttys010' } as never);
    agentDies(ended);
    const body = { ...buildRespawnBody(store.getSession(ended)!), central: { ...holder.central! } };
    const { json } = await api.call('POST', '/terminals', body);
    expect(store.getSession(String(json.terminalId))?.central).toBeUndefined();
    expect(centrals.byId(holder.central!.centralId)?.terminalId).toBe(holder.terminalId);
    expect(warnings()).toContain("It is live in another session's terminal");
  });

  it('another device gets no more than before: with the old shell open it gets a plain session', async () => {
    const card = await pinnedCentral();
    store.setSessionRemoteVisible(ID, true);
    agentDies(ID);
    const token = centrals.byId(card.central!.centralId)!.token;
    const { json } = await api.call('POST', '/terminals', { ...buildRespawnBody(store.getSession(ID)!), workingDir: DIR }, REMOTE);
    if (json.terminalId) expect(store.getSession(String(json.terminalId))?.central).toBeUndefined();
    expect(centrals.byId(card.central!.centralId)?.token).toBe(token);
  });
});
