// test/mcp/makeGlobalCentral.test.ts — POST /api/sessions/:id/make-global-central: a session that already runs becomes
// a Global central. A central's token reaches an agent only in its PTY's environment, so it is relaunched in a fresh
// terminal on the same card, resuming the same conversation.
//
// What must hold:
//   - same card, same conversation, a new Global central minted before the new PTY spawns; no token in the answer;
//   - the ★ survives what comes next: a restart, a pinned respawn, a workspace restore (a fork's too);
//   - everything that can refuse it refuses before the running agent is touched, and leaves no central behind;
//   - only this Mac may ask, and never a central.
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
import { config } from '../../server/serverConfig.js';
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
  throw new Error(`makeGlobalCentral.test must never signal a real process (pid ${pid})`);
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

/** A Codex thread id (UUIDv7: its first 48 bits are when it began) from Dec 31 2026, and its rollout's place. */
const codexThread = (tail: string): string => {
  const ms = new Date(2026, 11, 31, 9, 30).getTime().toString(16).padStart(12, '0');
  return `${ms.slice(0, 8)}-${ms.slice(8)}-7c91-a7c4-${tail}`;
};
function saveRollout(id: string): void {
  const day = join(home, '.codex/sessions/2026/12/31');
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, `rollout-2026-12-31T09-30-00-${id}.jsonl`), '{}\n');
}

/** A session that runs, as the app builds one: launched, re-keyed by its first hook, one prompt in. */
async function running(opts: { command?: string; id?: string; body?: Record<string, unknown>; transcript?: boolean } = {}): Promise<Session> {
  const command = opts.command ?? 'claude';
  const id = opts.id ?? ID;
  const { json } = await api.call('POST', '/terminals', {
    host: 'localhost', workingDir: DIR, command, sessionTitle: `Business ${n}`, forceNew: true, pinned: true, ...opts.body,
  });
  const hook = { session_id: id, agent_terminal_id: String(json.terminalId), cwd: DIR, tty_path: '/dev/ttys009', ...(command.startsWith('codex') ? { cli_source: 'codex' } : {}) };
  store.handleEvent({ ...hook, hook_event_name: 'SessionStart', startup_command: command, claude_pid: 810000 + n } as never);
  store.handleEvent({ ...hook, hook_event_name: 'UserPromptSubmit', prompt: 'hello', prompt_id: `p${n}` } as never);
  store.handleEvent({ ...hook, hook_event_name: 'Stop' } as never);
  if (opts.transcript !== false && command.startsWith('claude')) saveClaudeTranscript(id, DIR);
  mocks.createTerminal.mockClear();
  mocks.writeWhenReady.mockClear();
  return store.getSession(id)!;
}

const promote = (id: string, headers: Record<string, string> = {}, body: unknown = { confirm: true }) =>
  api.call('POST', `/sessions/${id}/make-global-central`, body, headers);

/** Nothing happened: no PTY opened or closed, no central, and the card is as it was. */
function expectUntouched(before: Session): void {
  expect(mocks.createTerminal).not.toHaveBeenCalled();
  expect(mocks.closeTerminalAndWait).not.toHaveBeenCalled();
  expect(centrals.list()).toEqual([]);
  const now = store.getSession(before.sessionId)!;
  expect(now.terminalId).toBe(before.terminalId);
  expect(now.status).toBe(before.status);
  expect(now.central).toEqual(before.central);
}

describe('a running session becomes a Global central', () => {
  it('on the same card, in the same conversation, with its token only in the new terminal', async () => {
    const before = await running();
    const { status, json } = await promote(ID);

    expect(status).toBe(200);
    const record = centrals.list()[0];
    expect(record).toMatchObject({ kind: 'global', scopeRef: null, name: `Business ${n}`, terminalId: json.terminalId });
    const marker = { centralId: record.centralId, kind: 'global', scopeRef: null, name: `Business ${n}` };
    expect(json.central).toEqual(marker);
    expect(JSON.stringify(json)).not.toContain(record.token);
    expect(mocks.createTerminal.mock.calls[0][0]).toMatchObject({ central: marker, workingDir: DIR });
    expect(mocks.closeTerminalAndWait).toHaveBeenCalledWith(before.terminalId);
    expect(typed()).toHaveLength(1);
    expect(typed()[0]).toMatch(new RegExp(`--resume '${ID}'$`));

    const after = store.getSession(ID)!;
    expect(after).toMatchObject({ sessionId: ID, title: before.title, pinned: true, terminalId: json.terminalId, central: marker });
    expect(after.promptHistory).toEqual(before.promptHistory);
    expect(mocks.broadcast.mock.calls.map(([m]) => m).filter((m) => m.type === 'session_update').at(-1).session.central).toEqual(marker);
  });

  it('Codex: the same thread, found by its rollout', async () => {
    const id = codexThread('9e38e8681001');
    saveRollout(id);
    await running({ command: 'codex', id });
    expect((await promote(id)).status).toBe(200);
    expect(typed()[0]).toMatch(new RegExp(`^codex .*resume '${id}'$|^codex resume '${id}'$`));
    expect(centrals.list()[0].cli).toBe('codex');
  });

  it('a conversation filed under the launch folder is resumed there, after the agent moved elsewhere', async () => {
    const before = await running();
    store.handleEvent({ session_id: ID, hook_event_name: 'SessionStart', source: 'compact', agent_terminal_id: before.terminalId, cwd: join(DIR, 'deeper') } as never);
    expect((await promote(ID)).status).toBe(200);
    expect(mocks.createTerminal.mock.calls[0][0].workingDir).toBe(DIR);
  });

  it('a second one under the same title gets a number', async () => {
    await running();
    await promote(ID);
    const other = uuidFor(7000 + n);
    await running({ id: other });
    await promote(other);
    expect(centrals.list().map((c) => c.name)).toEqual([`Business ${n}`, `Business ${n} 2`]);
  });
});

describe('a session shared with the person’s other devices', () => {
  it('stops being shared: sharing it never gave them every session', async () => {
    await running();
    store.setSessionRemoteVisible(ID, true);
    const { json } = await promote(ID);
    expect(json).toMatchObject({ ok: true, unshared: true });
    expect(store.getSession(ID)).toMatchObject({ remoteVisible: false, groupPrivate: true });
  });

  it('stays shared when it could not become a central', async () => {
    await running();
    store.setSessionRemoteVisible(ID, true);
    mocks.createTerminal.mockRejectedValueOnce(new Error('spawn failed'));
    expect((await promote(ID)).status).toBe(500);
    expect(store.getSession(ID)).toMatchObject({ remoteVisible: true, groupPrivate: false });
  });

  it('one that was not shared says nothing about it', async () => {
    await running();
    expect((await promote(ID)).json.unshared).toBeUndefined();
  });
});

describe('the ★ survives', () => {
  it('a restart: the same central with a new token', async () => {
    await running();
    await promote(ID);
    const first = centrals.list()[0];
    const { status, json } = await api.call('POST', `/sessions/${ID}/restart-terminal`, { confirm: true });
    expect(status).toBe(200);
    expect(centrals.byId(first.centralId)).toMatchObject({ kind: 'global', terminalId: json.terminalId });
    expect(centrals.byId(first.centralId)!.token).not.toBe(first.token);
    expect(store.getSession(ID)?.central?.centralId).toBe(first.centralId);
  });

  it('the agent being killed: a pinned respawn brings back the same central and conversation', async () => {
    await running();
    await promote(ID);
    const first = centrals.list()[0];
    store.handleEvent({ session_id: ID, hook_event_name: 'SessionStart', agent_terminal_id: first.terminalId, cwd: DIR, source: 'resume', tty_path: '/dev/ttys009' } as never);
    store.handleEvent({ session_id: ID, hook_event_name: 'SessionEnd', reason: 'other' } as never);
    const { json } = await api.call('POST', '/terminals', buildRespawnBody(store.getSession(ID)!));
    expect(centrals.byId(first.centralId)?.terminalId).toBe(json.terminalId);
    expect(typed().at(-1)).toMatch(new RegExp(`--resume '${ID}'$`));
  });

  it('an AASC restart: a fork with its own conversation is restored as the central it became', async () => {
    const fork = { isFork: true, originSessionId: uuidFor(7500) };
    await running({ body: fork });
    expect((await promote(ID)).status).toBe(200);
    const marker = store.getSession(ID)!.central!;
    // AASC stopped: no terminal and no token is left, only the saved card.
    live.clear();
    centrals.revoke(marker.centralId);
    store.handleEvent({ session_id: ID, hook_event_name: 'SessionEnd', reason: 'other' } as never);
    const { json } = await api.call('POST', '/terminals', {
      host: 'localhost', workingDir: DIR, command: 'claude', sessionTitle: `Business ${n}`, originalSessionId: ID,
      resumeSessionId: ID, central: marker, ...fork,
    });
    expect(centrals.byId(marker.centralId)?.terminalId).toBe(json.terminalId);
  });

  it('a fork asked for as a NEW central is still launched plain', async () => {
    const { json } = await api.call('POST', '/terminals', {
      host: 'localhost', workingDir: DIR, command: 'claude', forceNew: true, isFork: true, central: { kind: 'global' },
    });
    expect(store.getSession(String(json.terminalId))?.central).toBeUndefined();
    expect(centrals.list()).toEqual([]);
  });
});

describe('recovering a card a blank session took over', () => {
  it('/resume of the old conversation in the card’s own terminal re-keys the card back, and it can be promoted', async () => {
    const blank = uuidFor(7800 + n);
    const card = await running({ id: blank, transcript: false });
    saveClaudeTranscript(ID, DIR);
    const hook = { agent_terminal_id: card.terminalId, cwd: DIR, tty_path: '/dev/ttys009', claude_pid: 810000 + n };
    store.handleEvent({ ...hook, session_id: blank, hook_event_name: 'SessionEnd', reason: 'resume' } as never);
    store.handleEvent({ ...hook, session_id: ID, hook_event_name: 'SessionStart', source: 'resume' } as never);

    const back = store.getSession(ID)!;
    expect(back).toMatchObject({ sessionId: ID, terminalId: card.terminalId, title: card.title, pinned: true });
    expect(Object.values(store.getAllSessions()).filter((s) => s.terminalId === card.terminalId)).toHaveLength(1);

    expect((await promote(ID)).status).toBe(200);
    expect(typed().at(-1)).toMatch(new RegExp(`--resume '${ID}'$`));
    expect(store.getSession(ID)?.central?.name).toBe(`Business ${n}`);
  });
});

describe('refused before anything is stopped', () => {
  const refuses = async (before: Session, status: number, error: RegExp, headers = {}) => {
    const answer = await promote(before.sessionId, headers);
    expect(answer.status).toBe(status);
    expect(String(answer.json.error)).toMatch(error);
    expectUntouched(before);
  };

  it('another device, even for a session shared with it', async () => {
    const before = await running();
    store.setSessionRemoteVisible(ID, true);
    await refuses(before, 403, /only be started from this Mac/, REMOTE);
  });

  it('a central, asking for itself or for another session', async () => {
    const before = await running();
    await refuses(before, 403, /central/i, { 'x-aasc-client-id': 'mcp:central-x' });
    await refuses(before, 403, /central/i, { 'x-aasc-client-id': 'MCP:central-x' });
  });

  it('a request without the explicit confirm', async () => {
    const before = await running();
    expect((await promote(ID, {}, {})).status).toBe(400);
    expectUntouched(before);
  });

  it('a Claude session whose conversation is not on disk', async () => {
    await refuses(await running({ transcript: false }), 409, /conversation/);
  });

  it('a Codex session whose conversation is not on disk', async () => {
    await refuses(await running({ command: 'codex', id: codexThread('9e38e8681002') }), 409, /conversation/);
  });

  it('central sessions switched off', async () => {
    const before = await running();
    const mcp = config.mcp;
    config.mcp = { ...mcp, enabled: false };
    try {
      await refuses(before, 400, /Central sessions are off/);
    } finally {
      config.mcp = mcp;
    }
  });

  it('a tmux session', async () => {
    const before = await running();
    mocks.isTmuxBackedTerminal.mockReturnValue(true);
    await refuses(before, 409, /tmux/);
  });

  it('a remote host', async () => {
    await refuses(await running({ body: { host: 'build.example.com', username: 'dev' } }), 400, /this Mac only/);
  });

  it('a popup, and a fork that has no conversation of its own', async () => {
    await refuses(await running({ body: { isFloating: true, originSessionId: uuidFor(7501) } }), 409, /popup/);
    const origin = uuidFor(7600 + n);
    await refuses(await running({ id: origin, body: { isFork: true, originSessionId: origin } }), 409, /fork/);
  });

  it('a fork of a fork, whose agent still reports the conversation it was forked from', async () => {
    // The first fork's card is keyed by its terminal, so the second one's `originSessionId` names no conversation.
    const parent = uuidFor(7700 + n);
    const fork = await running({ id: parent, command: `claude --resume '${parent}' --fork-session`, body: { isFork: true, originSessionId: `term-first-${n}` } });
    await refuses(fork, 409, /no conversation id of its own/);
  });

  it('a session whose conversation another card answers for: its hooks would go to that card', async () => {
    // The card is still keyed by its terminal; a fork of it took its conversation's id.
    const before = await running();
    const { json } = await api.call('POST', '/terminals', { host: 'localhost', workingDir: DIR, command: 'claude', sessionTitle: 'Keyed by its terminal', forceNew: true });
    store.setLaunchResumeId(String(json.terminalId), ID);
    mocks.createTerminal.mockClear();
    mocks.writeWhenReady.mockClear();
    await refuses(store.getSession(String(json.terminalId))!, 409, /another card/);
    expect(before.sessionId).toBe(ID);
  });

  it('a session whose folder is gone: its conversation could not be resumed from anywhere else', async () => {
    const before = await running();
    rmSync(DIR, { recursive: true });
    await refuses(before, 409, /not found on this Mac/);
  });

  it('an agent that cannot be a central', async () => {
    await refuses(await running({ command: 'agy' }), 400, /Claude, Codex or OpenCode/);
  });

  it('a session with no terminal here', async () => {
    const before = await running();
    live.delete(before.terminalId!);
    await refuses(before, 409, /terminal/);
  });

  it('a session that is a central already keeps it', async () => {
    const before = await running({ body: { central: { kind: 'global' } } });
    const { status, json } = await promote(ID);
    expect(status).toBe(409);
    expect(String(json.error)).toMatch(/already/);
    expect(mocks.createTerminal).not.toHaveBeenCalled();
    expect(centrals.byId(before.central!.centralId)?.terminalId).toBe(before.terminalId);
  });

  it('a new terminal that does not open leaves the session running and no central', async () => {
    const before = await running();
    mocks.createTerminal.mockRejectedValueOnce(new Error('no pty'));
    const { status, json } = await promote(ID);
    expect(status).toBe(500);
    expect(String(json.error)).toContain('left untouched');
    expect(centrals.list()).toEqual([]);
    expect(mocks.closeTerminalAndWait).not.toHaveBeenCalled();
    expect(store.getSession(ID)).toMatchObject({ terminalId: before.terminalId });
    expect(store.getSession(ID)?.central).toBeUndefined();
  });

  it('an agent that survives the stop: no central is left behind, and the card is plain', async () => {
    await running();
    mocks.closeTerminalAndWait.mockResolvedValue(false);
    expect((await promote(ID)).status).toBe(500);
    expect(centrals.list()).toEqual([]);
    expect(store.getSession(ID)?.central).toBeUndefined();
  });
});

describe('another session starting in the same folder while the card is being relaunched', () => {
  it('a new one gets its own card: it does not take the ★ or the conversation', async () => {
    await running();
    const { json } = await promote(ID);
    const other = uuidFor(7300 + n);
    const second = await running({ id: other });
    expect(second.terminalId).not.toBe(json.terminalId);
    expect(second.central).toBeUndefined();
    expect(store.getSession(ID)).toMatchObject({ sessionId: ID, terminalId: json.terminalId, central: json.central });
  });

  it('one that was there already and ran /clear keeps its own card', async () => {
    const other = uuidFor(7350 + n);
    const neighbour = await running({ id: other });
    await running();
    const { json } = await promote(ID);
    const cleared = uuidFor(7400 + n);
    store.handleEvent({ session_id: cleared, hook_event_name: 'SessionStart', source: 'clear', agent_terminal_id: neighbour.terminalId, cwd: DIR, tty_path: '/dev/ttys012' } as never);
    expect(store.getSession(cleared)?.terminalId).toBe(neighbour.terminalId);
    expect(store.getSession(cleared)?.central).toBeUndefined();
    expect(store.getSession(ID)).toMatchObject({ sessionId: ID, terminalId: json.terminalId, central: json.central });
  });
});

describe('a paired phone, Full control or not', () => {
  it('has no rule for it in either list, so its profile answers 404 before the route', async () => {
    const { phoneRuleFor } = await import('../../server/mobile/phoneProfile.js');
    const { PHONE_FULL_ROUTES } = await import('../../server/mobile/phoneFullRoutes.js');
    // The neighbour it does have shows that both lookups work.
    expect(phoneRuleFor('POST', '/sessions/s1/restart-terminal')).not.toBeNull();
    expect(phoneRuleFor('POST', '/sessions/s1/make-global-central')).toBeNull();
    const full = (path: string): boolean => PHONE_FULL_ROUTES.some((r) => r.method.test('POST') && r.path.test(path));
    expect(full('/sessions/s1/restart-terminal')).toBe(true);
    expect(full('/sessions/s1/make-global-central')).toBe(false);
  });
});
